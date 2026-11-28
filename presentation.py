"""Isolated, prepared profile debrief. Never reads workspace assessment profiles."""
import json
import os
from pathlib import Path
from threading import RLock
from time import monotonic
from flask import Blueprint, jsonify, render_template, request
from presentation_visuals import charts, profile_presentation
from presentation_bundle import bundle_presentation, presentation_parts
from presentation_access import protect_presentation
from playback_logging import logger
from playback_event_tracker import PlaybackEventTracker
from tavus_client import TavusClient

SCRIPT_PATH = Path(__file__).resolve().parent / 'content/presentation.json'
PRESENTATION_BUDGET = 15 * 60
PRESETS = {name: SCRIPT_PATH.parent / f'presentations/{name}.json'
           for name in ('amethyst', 'mario', 'kevin', 'sheila-kieren', 'workforce-investor', 'iranian-american', 'iranian-american-fa')}

class Presentation:
    def __init__(self, client=None, clock=monotonic):
        self.client = client or TavusClient()
        self.client.pal_id = os.getenv('XQ_PRESENTATION_TAVUS_PAL_ID') or self.client.pal_id
        self.client.on_playback_event = self.on_playback
        self.client.on_system_event = self.on_system
        self.chapters = json.loads(SCRIPT_PATH.read_text())
        profile = json.loads(SCRIPT_PATH.with_name('presentation_profile.json').read_text())
        self.visuals = charts(profile)
        self.source = profile['source']
        self.language = 'en'
        self.revision = 0
        self.clock = clock
        self.lock = RLock()
        self.busy = False
        self.started_at = None
        self.index = 0
        self.completed = False
        self.tracker = PlaybackEventTracker()
        self.retired = set()
        self.shutdown_reason = None
        self.parts = presentation_parts({}, self.chapters)
        self.part_index = 0

    def status(self):
        with self.lock:
            remaining = PRESENTATION_BUDGET if self.started_at is None else max(0, int(PRESENTATION_BUDGET - (self.clock()-self.started_at)))
            active = bool(self.client.conversation_id)
            replica_ids = getattr(self.client, 'pal_participant_ids', set())
            part = self.parts[self.part_index]
            return dict(active=active, connected=self.client.connected, busy=self.busy,
                        index=self.index, completed=self.completed,
                        replica_participant_ids=sorted(replica_ids) if isinstance(replica_ids, (set, list, tuple)) else [],
                        pending=self.tracker.utterance_id is not None,
                        speaking=self.tracker.inference_id is not None,
                        remaining_seconds=remaining, shutdown_reason=self.shutdown_reason,
                        chapters=self.chapters, visuals=self.visuals, source=self.source, revision=self.revision,
                        language=self.language, narration_supported=self.language == 'en',
                        word_count=sum(len(c['text'].split()) for c in self.chapters),
                        session_id=self.client.conversation_id,
                        parts=self.parts, part_index=self.part_index, part_count=len(self.parts),
                        part_end_index=part['chapter_end'],
                        has_next_part=self.part_index < len(self.parts)-1,
                        part_word_count=sum(len(c['text'].split()) for c in
                                            self.chapters[part['chapter_start']:part['chapter_end']+1]))

    def configure(self, profile, preset=None):
        with self.lock:
            if self.busy or self.client.conversation_id:
                raise ValueError('End the presentation before changing its source.')
            if preset is not None:
                if not isinstance(preset, str) or preset not in PRESETS:
                    raise ValueError('Unknown prepared presentation.')
                if profile is not None:
                    raise ValueError('Choose a prepared presentation or an upload.')
                profile = json.loads(PRESETS[preset].read_text())
            if profile is None:
                chapters = json.loads(SCRIPT_PATH.read_text())
                recorded = json.loads(SCRIPT_PATH.with_name('presentation_profile.json').read_text())
                visuals, source = charts(recorded), recorded['source']
            elif isinstance(profile, dict) and 'presentation_version' in profile:
                chapters, visuals, source = bundle_presentation(profile)
            else:
                chapters, visuals, source = profile_presentation(profile)
            parts = presentation_parts(profile if isinstance(profile, dict) else {}, chapters)
            self.language = profile.get('language', 'en') if isinstance(profile, dict) and 'presentation_version' in profile else 'en'
            self.parts, self.part_index = parts, 0
            self.chapters, self.visuals, self.source = chapters, visuals, source
            self.index = 0
            self.completed = False
            self.revision += 1

    def chapter_part(self, index):
        if type(index) is not int or not 0 <= index < len(self.chapters):
            raise ValueError('Choose a chapter in this presentation.')
        return next(i for i, part in enumerate(self.parts) if index <= part['chapter_end'])

    def start(self, chapter_index=0):
        with self.lock:
            if self.language != 'en':
                raise ValueError('This Persian edition is for a human presenter. Use chapter preview and the full script; Persian avatar narration is not configured.')
            if self.busy or self.client.conversation_id:
                raise ValueError('End the existing presentation before starting another.')
            self.part_index = self.chapter_part(chapter_index)
            self.index = chapter_index
            self.busy = True
            self.completed = False
            self.shutdown_reason = None
            self.tracker.clear()
            self.retired.clear()
            self.started_at = self.clock()
        try:
            data = self.client.create_conversation(
                conversation_name='XQ Investor Presentation', max_call_duration=PRESENTATION_BUDGET)
            return {key: data[key] for key in ('conversation_id','conversation_url','meeting_token') if key in data}
        finally:
            with self.lock:
                self.busy = False

    def next_part(self, expected_session_id):
        """End the completed part before creating the next room. Never retry Echo."""
        with self.lock:
            part = self.parts[self.part_index]
            if (self.busy or not isinstance(expected_session_id, str) or not expected_session_id
                    or expected_session_id != self.client.conversation_id):
                raise ValueError('This presentation connection has changed. Refresh before continuing.')
            if (self.shutdown_reason or self.tracker.utterance_id is not None or not self.completed
                    or self.index != part['chapter_end'] or self.part_index >= len(self.parts)-1):
                raise ValueError('Finish the current part before continuing to the next one.')
            self.busy = True
        try:
            # Provider operations can wait on callbacks; do not hold self.lock.
            self.client.end_conversation()
            with self.lock:
                self.part_index += 1
                self.index = self.parts[self.part_index]['chapter_start']
                self.completed = False
                self.tracker.clear()
                self.shutdown_reason = None
                self.started_at = self.clock()
                # Retain retired inference IDs across the handoff as extra protection.
            data = self.client.create_conversation(
                conversation_name=f'XQ Presentation · {self.parts[self.part_index]["title"]}',
                max_call_duration=PRESENTATION_BUDGET)
            return {key: data[key] for key in ('conversation_id','conversation_url','meeting_token') if key in data}
        except Exception:
            with self.lock:
                self.shutdown_reason = 'part_transition_failed'
            raise
        finally:
            with self.lock:
                self.busy = False

    def play(self, action, chapter_index=None):
        with self.lock:
            if self.busy or not self.client.conversation_id or not self.client.connected:
                raise ValueError('Wait for the presentation connection before playing.')
            if self.shutdown_reason or self.status()['remaining_seconds'] == 0:
                raise ValueError('The presentation time budget has ended. End this session to start again.')
            if self.tracker.utterance_id is not None:
                raise ValueError('Wait for the current chapter to finish, or end the presentation.')
            if action not in ('play','next','repeat'):
                raise ValueError('Unknown presentation action.')
            if chapter_index is not None:
                if action != 'play' or self.chapter_part(chapter_index) != self.part_index:
                    raise ValueError('Start a new session to play another part.')
                self.index = chapter_index
            if action == 'next':
                if not self.completed or self.index >= self.parts[self.part_index]['chapter_end']:
                    raise ValueError('There is no completed chapter to advance from.')
                self.index += 1
            self.completed = False
            self.tracker.arm(self.index+1)
            # Preserve ownership if delivery is uncertain; never blindly retry.
            self.client.speak(self.chapters[self.index]['text'])

    def on_playback(self, event):
        with self.lock:
            if self.busy or self.shutdown_reason or not self.client.conversation_id:
                return
            if event.get('conversation_id') not in (None, self.client.conversation_id):
                return
            inference = event.get('inference_id')
            if inference in self.retired:
                return
            finished = self.tracker.handle_event(event)
            if finished is not None:
                self.retired.add(inference)
                self.completed = True
            elif event.get('event_type') == PlaybackEventTracker.STOPPED and self.tracker.utterance_id is None:
                if inference:
                    self.retired.add(inference)

    def on_system(self, event):
        with self.lock:
            if self.busy or not self.client.conversation_id or event.get('conversation_id') not in (None, self.client.conversation_id):
                return
            reason = (event.get('properties') or {}).get('shutdown_reason')
            self.shutdown_reason = reason or self.shutdown_reason or 'conversation_ended'
            self.client.connected = False
            self.tracker.clear()

    def end(self):
        with self.lock:
            if self.busy:
                raise ValueError('A connection change is already in progress.')
            self.busy = True
        try:
            self.client.end_conversation()
            with self.lock:
                self.tracker.clear()
                self.started_at = None
                self.completed = False
                self.shutdown_reason = None
        finally:
            with self.lock:
                self.busy = False

def create_presentation_blueprint(presentation=None):
    blueprint = Blueprint('presentation', __name__)
    protect_presentation(blueprint)
    instance = presentation
    instance_lock = RLock()

    def current():
        nonlocal instance
        with instance_lock:
            if instance is None:
                instance = Presentation()
            return instance

    @blueprint.get('/presentation')
    def page():
        return render_template('presentation.html')

    @blueprint.get('/api/presentation/status')
    def status():
        response = jsonify(current().status())
        response.headers['Cache-Control'] = 'no-store'
        return response

    @blueprint.post('/api/presentation/<action>')
    def action(action):
        try:
            session = current()
            if action == 'source':
                if request.content_length is None or request.content_length > 1_000_000:
                    return jsonify(error='Choose a profile JSON smaller than 1 MB.'), 413
                data = request.get_json()
                if not isinstance(data, dict) or 'profile' not in data:
                    return jsonify(error='Supply a profile object, or null for the recorded example.'), 400
                try:
                    session.configure(data['profile'], preset=data.get('preset'))
                except (ValueError, TypeError, KeyError, AttributeError) as error:
                    return jsonify(error=str(error)), 400
                return jsonify(ok=True)
            if action == 'start' or (action == 'play' and request.data):
                data = request.get_json(silent=True) if request.data else {}
                if not isinstance(data, dict):
                    return jsonify(error='Supply a chapter selection object.'), 400
                if action == 'start':
                    return jsonify(conversation=session.start(data.get('chapter_index', 0)))
                if type(data.get('chapter_index')) is not int:
                    return jsonify(error='Supply a chapter index.'), 400
                session.play('play', data['chapter_index'])
                return jsonify(ok=True)
            if action == 'next-part':
                data = request.get_json(silent=True)
                if not isinstance(data, dict):
                    return jsonify(error='Supply the completed presentation session.'), 400
                return jsonify(conversation=session.next_part(data.get('session_id')))
            if action == 'end':
                session.end()
            elif action in ('play','repeat','next'):
                session.play(action)
            else:
                return jsonify(error='Unknown presentation action.'), 404
            return jsonify(ok=True)
        except ValueError as error:
            return jsonify(error=str(error)), 409
        except Exception:
            logger.exception('Presentation service failed')
            return jsonify(error='Presentation service unavailable. End the session before retrying; check the server diagnostics.'), 502
    return blueprint
