const $ = id => document.getElementById(id);
let frame = null, joined = false, busy = false, state = {}, online = false, scriptLoaded = false;
let scriptRevision = null, visualKey = null, previewIndex = 0;
let selectedLiveChapter = null;
let showcase = false;
function setShowcase(enabled) {
    showcase = enabled;
    $('presentation-layout').classList.toggle('showcase', enabled);
    $('showcase-toggle').setAttribute('aria-pressed', String(enabled));
    $('showcase-toggle').textContent = enabled ? 'Return to split view' : 'Showcase view';
}
$('showcase-toggle').addEventListener('click', () => setShowcase(!showcase));
window.addEventListener('keydown', event => { if (event.key === 'Escape') setShowcase(false); });
function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
async function api(action, method = 'POST', body = null) {
    const response = await fetch('/api/presentation/' + action, {method, cache:'no-store',
        ...(body === null ? {} : {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}),
        ...(method === 'GET' ? {signal:AbortSignal.timeout(5000)} : {})});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The presentation service could not be reached.');
    return data;
}
function controls() {
    $('preview-chapter').disabled = busy || state.busy || (state.active && (!joined || !online || !!state.shutdown_reason));
    $('profile-upload').disabled = busy || state.active || state.busy;
    $('reset-source').disabled = busy || state.active || state.busy;
    $('amethyst-source').disabled = busy || state.active || state.busy;
    $('mario-source').disabled = busy || state.active || state.busy;
    $('kevin-source').disabled = busy || state.active || state.busy;
    $('family-source').disabled = busy || state.active || state.busy;
    $('workforce-source').disabled = busy || state.active || state.busy;
    $('iranian-source').disabled = busy || state.active || state.busy;
    $('iranian-fa-source').disabled = busy || state.active || state.busy;
    $('start').hidden = state.active;
    $('start').disabled = !online || busy || state.active || state.busy || state.narration_supported === false;
    $('end').hidden = !state.active && !frame;
    $('end').disabled = busy || state.busy;
    const ready = online && joined && state.active && state.connected && !state.shutdown_reason && state.remaining_seconds > 0 && !busy && !state.busy && !state.pending;
    $('play').disabled = !ready;
    $('repeat').disabled = !ready;
    $('resume-chapter').hidden = !state.active || selectedLiveChapter === null;
    $('resume-chapter').disabled = $('preview-chapter').disabled;

    const boundary = state.has_next_part && state.index === state.part_end_index;
    $('next').textContent = boundary ? `Continue to Part ${state.part_index+2} →` : 'Next chapter →';
    $('next').disabled = !ready || !state.completed || (!boundary && state.index >= state.chapters.length-1);
}
function render(data) {
    if (state.session_id !== data.session_id || !data.active) selectedLiveChapter = null;
    state = data; online = true;
    const language = data.language === 'fa' ? 'fa' : 'en';
    for (const id of ['chapter-visual', 'chapter-title', 'script', 'full-script', 'chapters', 'preview-chapter', 'visual-source']) {
        $(id).lang = language;
        $(id).dir = language === 'fa' ? 'rtl' : 'ltr';
    }
    $('language-note').hidden = data.narration_supported !== false;
    $('language-note').textContent = data.narration_supported === false
        ? 'Persian edition: use chapter preview and the full script for a human-led presentation. Persian avatar narration is not configured.' : '';
    if (frame?.setReplicaIds) frame.setReplicaIds(data.replica_participant_ids || []);
    if (scriptRevision !== data.revision) {
        scriptLoaded = false; visualKey = null; scriptRevision = data.revision; previewIndex = 0;
        $('chapters').replaceChildren(); $('full-script').replaceChildren();
        $('preview-chapter').replaceChildren();
    }
    if (!scriptLoaded) {
        for (const chapter of data.chapters) {
            const option = document.createElement('option'); option.value = $('preview-chapter').children.length;
            option.textContent = chapter.title; $('preview-chapter').appendChild(option);
            const li = document.createElement('li'); li.textContent = chapter.title; $('chapters').appendChild(li);
            const h = document.createElement('h3'); h.textContent = chapter.title;
            const p = document.createElement('p'); p.textContent = chapter.text; $('full-script').append(h,p);
        }
        scriptLoaded = true;
    }
    const displayIndex = data.active ? data.index : previewIndex;
    if (data.active) previewIndex = data.index;
    $('preview-chapter').value = String(selectedLiveChapter ?? displayIndex);
    [...$('chapters').children].forEach((li,i) => i === displayIndex ? li.setAttribute('aria-current','step') : li.removeAttribute('aria-current'));
    $('chapter-title').textContent = data.chapters[displayIndex].title;
    $('script').textContent = data.chapters[displayIndex].text;
    $('visual-source').textContent = data.source;
    const key = data.chapters[displayIndex].visual;
    if (visualKey !== `${data.revision}:${displayIndex}`) {
        renderVisual(data.visuals?.[key]);
        visualKey = `${data.revision}:${displayIndex}`;
    }
    $('runtime').textContent = data.word_count + ' words · approximately ' + Math.ceil(data.word_count/150) + '–' + Math.ceil(data.word_count/110) + ' minutes of speech';
    $('budget').textContent = data.active ? Math.floor(data.remaining_seconds/60) + ':' + String(data.remaining_seconds%60).padStart(2,'0') + ' remaining in session budget' : '15-minute session budget';
    if (data.part_count > 1) {
        $('runtime').textContent += ` · ${data.part_count} parts`;
        $('budget').textContent = data.active
            ? `${data.parts[data.part_index].title} · ${$('budget').textContent}`
            : `${data.part_count} consecutive sessions · up to 15 minutes each`;
    }
    $('status').textContent = data.shutdown_reason === 'part_transition_failed' ? 'The next part could not connect. End the presentation before retrying.' :
        data.shutdown_reason === 'max_call_duration' || (data.active && !data.remaining_seconds) ? 'Session time limit reached. End this session before starting again.' :
        data.shutdown_reason ? 'The provider ended the presentation. End this session before starting again.' :
        data.busy ? 'Updating the presentation connection…' :
        !data.active ? (data.narration_supported === false ? 'Ready for a human-led presentation. Choose a chapter to present.' : 'Ready for your presentation.') :
        !data.connected ? 'Waiting for the video connection. If it does not return, end the session.' :
        !joined ? 'This page has not joined the existing session. End it before starting again.' :
        data.speaking ? 'Presenting: ' + data.chapters[data.index].title :
        data.pending ? 'Script submitted. Waiting for speech to begin.' :
        data.completed ? (data.has_next_part && data.index === data.part_end_index
            ? `Part ${data.part_index+1} complete. ${$('autoplay').checked ? 'Continuing to the next part…' : 'Choose Continue when ready.'}`
            : 'Chapter complete.') : 'Connected and ready to present.';
    controls();
}
$('preview-chapter').addEventListener('change', () => {
    const index = Number($('preview-chapter').value);
    if (state.active) selectedLiveChapter = index === state.index ? null : index;
    else previewIndex = index;
    render(state);
});
function renderVisual(chart) {
    const container = $('chapter-visual'); container.replaceChildren();
    container.dataset.kind = chart?.kind || 'overview';
    function node(tag, text, className) {
        const el = document.createElement(tag); el.textContent = text;
        if (className) el.className = className;
        return el;
    }
    if (!chart) { container.append(node('p', 'No chart is assigned to this chapter.')); return; }
    container.append(node('h2', chart.title), node('p', chart.note, 'chart-note'));
    if (chart.kind === 'investor') { renderInvestorVisual(container, chart); return; }
    if (chart.kind === 'discussion') {
        const list = node('ul', '', 'discussion-points');
        for (const point of chart.points) list.append(node('li', point));
        container.append(list); return;
    }
    if (chart.kind === 'report_gallery') {
        const gallery = node('div', '', 'report-gallery');
        for (const item of chart.items) {
            const figure = node('figure', '', 'report-page');
            const link = node('a', '', 'report-image-link');
            link.href = item.image; link.target = '_blank'; link.rel = 'noopener';
            link.setAttribute('aria-label', `Open full-size report: ${item.title}`);
            const image = document.createElement('img');
            image.src = item.image; image.alt = item.alt;
            link.append(image);
            figure.append(node('h3', item.title), link, node('figcaption', item.attribution, 'chart-note'));
            gallery.append(figure);
        }
        container.append(gallery); return;
    }
      if (chart.kind === 'report_image') {
          const figure = node('figure', '', 'report-wheel');
          const image = document.createElement('img');
          image.src = chart.image; image.alt = chart.alt;
          const caption = node('figcaption', '', 'report-wheel-legend');
          for (const label of chart.legend) caption.append(node('p', label));
          figure.append(image, caption);
          container.append(figure, node('p', chart.attribution, 'chart-note'));
          return;
      }
    if (chart.kind === 'force_ranks') {
        const list = node('ol', '', 'force-priorities');
        for (const item of chart.items) {
            const row = node('li', '', 'force-priority');
            row.value = item.rank;
            const badge = node('span', String(item.rank), 'force-rank score-bar');
            badge.dataset.color = item.color;
            row.append(badge, node('strong', item.label));
            row.setAttribute('aria-label', `Priority ${item.rank}: ${item.label}`);
            list.append(row);
        }
        container.append(list);
        return;
    }
    if (chart.kind === 'aci') {
        const panels = node('div', '', 'aci-panels');
        const value = score => typeof score === 'number' && Number.isFinite(score) ? String(score) : 'Not reported';
        const arrows = {over:'↑', mixed:'↕', under:'↓'};
        for (const panel of chart.panels) {
            const section = node('section', '', 'aci-panel');
            section.append(node('h3', panel.title));
            const summary = node('div', '', 'aci-summary');
            summary.append(node('span', 'Reported clarity average'), node('strong', value(panel.clarity_average)));
            if (typeof panel.clarity_average === 'number') section.append(summary);
            const grid = node('div', '', 'aci-grid');
            const axis = node('div', '', 'aci-axis');
            for (const tick of ['100', '75', '50', '25', '0']) axis.append(node('span', tick));
            grid.append(axis);
            for (const dimension of panel.dimensions) {
                const column = node('div', '', 'aci-column');
                column.append(node('span', dimension.context, 'aci-context'));
                const well = node('div', '', 'aci-well');
                well.setAttribute('aria-label', `${dimension.label}: clarity ${value(dimension.clarity)}`);
                const bar = node('div', '', 'score-bar'); bar.dataset.color = dimension.color;
                const known = typeof dimension.clarity === 'number' && Number.isFinite(dimension.clarity);
                bar.style.height = known ? `${Math.max(0, Math.min(100, dimension.clarity))}%` : '0%';
                well.append(bar); column.append(well);
                column.append(node('strong', value(dimension.clarity), 'aci-value'), node('span', dimension.label, 'aci-label'));
                column.append(node('span', `${arrows[dimension.bias] || '—'} ${dimension.valuation}`, 'aci-valuation'));
                if (typeof dimension.blind_spot === 'number') column.append(node('span', `Blind spot: ${value(dimension.blind_spot)}`, 'aci-blind-spot'));
                grid.append(column);
            }
            section.append(grid, node('p', `Emotional bias distortion: ${value(panel.emotional_bias_distortion)}`, 'aci-distortion'));
            if (panel.problems?.length) {
                const details = node('details', '', 'aci-problems');
                details.append(node('summary', 'Problem solving and decision making'));
                details.append(node('p', 'Reported scores and the report’s numbered reference markers. The shaded population ranges are not estimated.', 'chart-note'));
                for (const problem of panel.problems) {
                    const row = node('div', '', 'aci-problem');
                    row.append(node('span', problem.label), node('strong', value(problem.value)));
                    const track = node('div', '', 'score-track');
                    const bar = node('div', '', 'score-bar');
                    bar.style.width = typeof problem.value === 'number' ? `${problem.value}%` : '0%';
                    track.append(bar); row.append(track, node('small', `Report reference: ${value(problem.reference)}`));
                    details.append(row);
                }
                section.append(details);
            }
            panels.append(section);
        }
        container.append(panels, node('p', 'Green · Intrinsic (people / self). Yellow · Extrinsic (tasks / roles). Blue · Systemic (systems / future). Blind spots and emotional bias distortion are separate from clarity; higher does not mean better.', 'chart-note'));
        return;
    }
    if (chart.kind === 'disc') {
        const plots = node('div', '', 'disc-plots');
        for (const profile of chart.profiles) {
            const plot = node('section', '', 'disc-plot');
            plot.append(node('h3', profile.label));
            const grid = node('div', '', 'disc-grid');
            const axis = node('div', '', 'disc-axis');
            for (const tick of ['100', '75', '50', '25', '0']) axis.append(node('span', tick));
            grid.append(axis);
            for (const score of profile.scores) {
                const column = node('div', '', 'disc-column');
                const known = typeof score.value === 'number' && Number.isFinite(score.value);
                column.dataset.focus = String(chart.focus.includes(score.key));
                column.setAttribute('aria-label', `${profile.label} ${score.label}: ${known ? score.value : 'Not reported'}`);
                column.append(node('strong', known ? String(score.value) : '—', 'disc-value'));
                const well = node('div', '', 'disc-well');
                const bar = node('div', '', 'score-bar'); bar.dataset.color = score.key;
                bar.style.height = known ? `${Math.max(0, Math.min(100, score.value))}%` : '0%';
                if (profile.label === 'Adapted') bar.classList.add('adapted');
                well.append(bar); column.append(well, node('span', score.key)); grid.append(column);
            }
            plot.append(grid); plots.append(plot);
        }
        container.append(plots, node('p', 'D · Dominance   I · Influence   S · Steadiness   C · Compliance. A dash means not reported.', 'chart-note'));
        return;
    }
    for (const card of chart.cards || []) {
        const el = node('div', '', 'perspective-card');
        el.append(node('h3', card.title), node('p', card.text)); container.append(el);
    }
    if (chart.rows) {
        const scale = node('div', '', 'chart-scale');
        for (const tick of ['0', '50', '100']) scale.append(node('span', tick));
        container.append(scale);
    }
    const composites = node('div', '', 'eq-composites');
    for (const row of chart.rows || []) {
        if (row.composite) {
            const value = row.series[0].value;
            const tile = node('div', '', 'eq-composite');
            tile.dataset.color = row.label === 'Self composite' ? 'self' : row.label === 'Others composite' ? 'others' : 'total';
            tile.append(node('span', row.label), node('strong', value == null ? 'Not reported' : String(value)));
            composites.append(tile); continue;
        }
        const group = node('div', '', 'score-group'); group.append(node('h3', row.label));
        for (const series of row.series) {
            const line = node('div', '', 'score-line');
            const known = typeof series.value === 'number' && Number.isFinite(series.value);
            line.append(node('span', series.label), node('strong', known ? String(series.value) : 'Not reported'));
            const track = node('div', '', 'score-track');
            track.setAttribute('aria-hidden', 'true');
            if (known) {
                const bar = node('div', '', 'score-bar');
                bar.dataset.color = series.color;
                bar.style.width = `${Math.max(0, Math.min(100, series.value))}%`;
                if (series.label === 'Adapted') bar.classList.add('adapted');
                track.append(bar);
            } else track.classList.add('missing');
            line.append(track); group.append(line);
        }
        container.append(group);
    }
    if (composites.children.length) {
        container.append(node('h3', 'Reported composites', 'composite-title'), composites);
    }
}
async function changeSource(profile, preset = null) {
    const response = await fetch('/api/presentation/source', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({profile, preset})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load this profile.');
}
$('profile-upload').addEventListener('change', () => run(async () => {
    const file = $('profile-upload').files[0];
    if (!file) return;
    try {
        if (file.size > 950000) throw new Error('Choose a profile JSON smaller than 950 KB.');
        await changeSource(JSON.parse(await file.text()));
    } finally { $('profile-upload').value = ''; }
}));
$('reset-source').addEventListener('click', () => run(() => changeSource(null)));
$('amethyst-source').addEventListener('click', () => run(() => changeSource(null, 'amethyst')));
$('mario-source').addEventListener('click', () => run(() => changeSource(null, 'mario')));
$('kevin-source').addEventListener('click', () => run(() => changeSource(null, 'kevin')));
$('family-source').addEventListener('click', () => run(() => changeSource(null, 'sheila-kieren')));
$('workforce-source').addEventListener('click', () => run(() => changeSource(null, 'workforce-investor')));
$('iranian-source').addEventListener('click', () => run(() => changeSource(null, 'iranian-american')));
$('iranian-fa-source').addEventListener('click', () => run(() => changeSource(null, 'iranian-american-fa')));
async function refresh() {
    try { render(await api('status','GET')); }
    catch { online = false; $('status').textContent = 'Live updates unavailable. Reconnecting…'; controls(); }
}
async function run(action) {
    if (busy) return false;
    busy = true; notice(); controls();
    try { await action(); return true; } catch (error) { notice(error.message); return false; }
    finally {
        try { await refresh(); }
        finally { busy = false; controls(); }
    }
}
async function end() {
    await api('end');
    joined = false;
    if (frame) { await frame.destroy(); frame = null; }
    $('placeholder').hidden = false;
}
async function start(chapterIndex = previewIndex) {
    if (!window.DailyIframe) throw new Error('Video player unavailable. Check your internet connection and reload.');
    const data = await api('start', 'POST', {chapter_index:chapterIndex});
    await joinConversation(data);
    await api('play');
}
$('resume-chapter').addEventListener('click', () => run(async () => {
    const index = selectedLiveChapter;
    if (index === null) return;
    const part = state.parts[state.part_index];
    if (!state.pending && index >= part.chapter_start && index <= part.chapter_end) {
        await api('play', 'POST', {chapter_index:index});
    } else {
        await end();
        previewIndex = index;
        await start(index);
    }
    selectedLiveChapter = null;
}));
async function joinConversation(data) {
    await refresh();
    const player = new window.PresentationPlayer($('video-container'), $('placeholder'), notice);
    frame = player;
    player.on('error', () => { if (frame === player) { joined=false; controls(); notice('Video connection failed. End the presentation before retrying.'); } });
    player.on('left-meeting', () => { if (frame === player) { joined=false; controls(); } });
    const c = data.conversation;
    await player.join({url:c.conversation_url, startVideoOff:true, startAudioOff:true, userName:'XQ Presentation Viewer', ...(c.meeting_token ? {token:c.meeting_token} : {})});
    joined = true;
    await waitForPresenter();
}
async function nextPart(automatic = false) {
    const sessionId = state.session_id;
    joined = false;
    const previous = frame;
    frame = null;
    if (previous) await previous.destroy();
    const data = await api('next-part', 'POST', {session_id:sessionId});
    await joinConversation(data);
    if (!automatic || $('autoplay').checked) await api('play');
}
async function next(automatic = false) {
    if (state.has_next_part && state.index === state.part_end_index) await nextPart(automatic);
    else await api('next');
}
async function waitForPresenter() {
    // Room join can precede the replica. Require its video and backend presence,
    // then allow a short warm-up before the first Echo. Never resend blindly.
    const deadline = Date.now() + 45000;
    let readySince = null;
    do {
        await refresh();
        if (state.shutdown_reason || !state.active)
            throw new Error('The presentation ended before speech could begin. End this session and try again.');
        const ready = online && joined && state.connected
            && state.replica_participant_ids?.length > 0
            && !!frame?.video?.srcObject;
        if (ready) {
            if (readySince === null) readySince = Date.now();
            $('status').textContent = 'Presenter connected. Preparing speech…';
            if (Date.now() - readySince >= 5000) return;
        } else {
            readySince = null;
            $('status').textContent = 'Waiting for the presenter to be ready…';
        }
        await new Promise(resolve=>setTimeout(resolve,300));
    } while (Date.now()<deadline);
    throw new Error('The presenter did not become ready. End this presentation and try again.');
}
for (const [id, action] of Object.entries({start, end, play:()=>api('play'), next, repeat:()=>api('repeat')}))
    $(id).addEventListener('click',()=>run(action));
document.querySelectorAll('a[href="/"]').forEach(link=>link.addEventListener('click',event=>{
    if (busy || state.active) { event.preventDefault(); notice('End the presentation before leaving this page.'); }
}));
window.addEventListener('beforeunload',event=>{if(state.active){event.preventDefault();event.returnValue='';}});
async function poll() {
    await refresh();
    if (online && joined && !busy && !state.busy && !state.shutdown_reason && state.connected && state.completed && !state.pending && selectedLiveChapter === null && $('autoplay').checked) {
        if (state.index < state.chapters.length-1) {
            // A failed handoff must stop automatic requests, not create retry loops.
            if (!await run(()=>next(true))) $('autoplay').checked = false;
        }
        else { await run(end); if (!state.active) notice('Presentation complete. Thank you.'); }
    }
    setTimeout(poll,1000);
}
poll();
