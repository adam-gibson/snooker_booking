'use strict';

// Shows that something is happening while the site waits for Google Sheets, which can take a few seconds:
// a message at the bottom of the screen, and a spinner on the button that was pressed.
// Use: const reply = await busy('Saving…', () => …, reply => reply.ok && 'Saved');
const busy = (() => {
  const pill = document.createElement('div');
  pill.className = 'progress';
  pill.setAttribute('role', 'status');
  pill.hidden = true;
  let running = 0, pressed = null, pressedAt = 0, timer;

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) { pressed = b; pressedAt = Date.now(); }
  }, true);
  // An open dialog covers the page, so the message has to sit inside it to be seen.
  const place = () => (document.querySelector('dialog[open]') || document.body).append(pill);
  document.addEventListener('close', () => document.body.append(pill), true);

  const show = (text, done) => {
    pill.textContent = text;
    pill.classList.toggle('done', !!done);
    pill.hidden = false;
    place();
  };

  return async (text, work, done) => {
    const button = pressed && (pressed.disabled || Date.now() - pressedAt < 500) ? pressed : null;
    running++;
    clearTimeout(timer);
    show(text);
    timer = setTimeout(() => show(text.replace('…', '') + '. This can take a few seconds…'), 4000);
    if (button) button.classList.add('working');
    let doneText = '';
    try {
      const result = await work();
      doneText = (done && done(result)) || '';
      return result;
    } finally {
      running--;
      if (button) button.classList.remove('working');
      if (!running) {
        clearTimeout(timer);
        if (doneText) {
          show(doneText, true);
          timer = setTimeout(() => { pill.hidden = true; }, 1800);
        } else pill.hidden = true;
      }
    }
  };
})();
