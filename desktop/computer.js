'use strict';

// Renders the local runner's state: one sentence about what is happening and
// at most two buttons for the next step.

const api = window.desktopComputer;
const $ = (id) => document.getElementById(id);

function host(server) {
  try { return new URL(server).host; } catch { return 'your server'; }
}

const VIEWS = {
  idle: () => ({ badge: ['Not connected', ''], message: 'Connect to your server first. Analyses can then run on this computer.' }),
  checking: () => ({ badge: ['Checking', 'busy'], progress: 'Checking R on this computer…' }),
  'needs-r': (s) => ({ badge: ['Needs R', 'warn'], message: `${s.message || 'R is not installed on this computer.'} Install R, then click Check again.`,
    actions: [['Download R', 'download-r'], ['Check again', 'check', 'secondary']] }),
  'needs-packages': (s) => ({ badge: ['Setup needed', 'warn'],
    message: s.message || `R ${s.rVersion} is installed. ${s.missing.length} more R package${s.missing.length === 1 ? ' is' : 's are'} needed. Installing takes 5 to 20 minutes.`,
    missing: s.missing, actions: [['Install packages', 'install']] }),
  installing: (s) => ({ badge: ['Installing', 'busy'], message: 'Installing R packages. You can keep working meanwhile.', progress: s.progress || 'Working…' }),
  'needs-pairing': (s) => ({ badge: ['Not connected', 'warn'], message: s.message || `Connect this computer to ${host(s.server)} to run your analyses here. Your data stays on this computer.`,
    actions: [['Connect this computer', 'pair']] }),
  pairing: (s) => ({ badge: ['Connecting', 'busy'], message: 'Click Connect in the main window to approve this computer.',
    pairCode: s.pairCode, actions: [['Cancel', 'cancel-pair', 'secondary']] }),
  starting: (s) => ({ badge: ['Starting', 'busy'], progress: s.message || 'Starting R…' }),
  online: (s) => (s.unavailable?.length
    ? { badge: ['Online', 'ok'], message: s.message || `Ready. Not set up yet: ${s.unavailable.map((a) => a.label).join(', ')}. Installing takes 10 to 30 minutes.`,
      actions: [['Install', 'install'], ['Pause', 'pause', 'secondary']] }
    : { badge: ['Online', 'ok'], message: s.message || 'Ready. Analyses you start run on this computer.', actions: [['Pause', 'pause', 'secondary']] }),
  reconnecting: (s) => ({ badge: ['Reconnecting', 'warn'], message: s.message }),
  'r-failed': (s) => ({ badge: ['R could not start', 'warn'], message: `${s.message} Analyses sent to this computer wait until R runs here.`,
    actions: [['Try again', 'start'], ['Pause', 'pause', 'secondary']] }),
  error: (s) => ({ badge: ['Restarting', 'warn'], message: s.message, actions: [['Pause', 'pause', 'secondary']] }),
  paused: () => ({ badge: ['Paused', ''], message: 'Paused. Analyses you start wait until you resume.', actions: [['Resume', 'start']] }),
};

function render(state) {
  const view = (VIEWS[state.phase] || VIEWS.idle)(state);
  $('computer-name').textContent = state.computerName || '';
  $('badge').textContent = view.badge[0];
  $('badge').className = `badge ${view.badge[1]}`;
  $('message').textContent = view.message || '';
  $('message').hidden = !view.message;
  $('progress').hidden = !view.progress;
  $('progress-text').textContent = view.progress || '';
  $('pair-code').hidden = !view.pairCode;
  $('pair-code').innerHTML = '';
  if (view.pairCode) {
    $('pair-code').append('Code ');
    const strong = document.createElement('strong');
    strong.textContent = view.pairCode;
    $('pair-code').append(strong);
  }
  $('missing').hidden = !view.missing?.length;
  $('missing-list').textContent = (view.missing || []).join(', ');
  const actions = $('actions');
  actions.replaceChildren(...(view.actions || []).map(([label, action, style]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (style) button.className = style;
    button.addEventListener('click', () => { button.disabled = true; api.act(action).finally(() => { button.disabled = false; }); });
    return button;
  }));
  actions.hidden = !view.actions?.length;
}

api.onStatus(render);
api.getStatus().then(render);
api.getOpenAtLogin().then((value) => { $('open-at-login').checked = value; });
$('open-at-login').addEventListener('change', (event) => api.setOpenAtLogin(event.target.checked));
api.getUnconfinedR().then(({ offered, allowed }) => {
  $('unconfined-r-row').hidden = !offered;
  $('unconfined-r-note').hidden = !offered;
  $('unconfined-r').checked = allowed;
});
$('unconfined-r').addEventListener('change', async (event) => { event.target.checked = await api.setUnconfinedR(event.target.checked); });
$('show-log').addEventListener('click', () => api.act('show-log'));
