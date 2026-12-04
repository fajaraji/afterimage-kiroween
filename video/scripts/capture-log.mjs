// Validator for the click logs in video/capture/*.json (spec 10, task 4).
// A log is plain data: no case IDs, only times, positions, labels and short command facts.

export const SCHEMA = 'afterimage.click-log/1';
export const FRAME = { width: 1920, height: 1080 };

// A case ID is 22 URL-safe base64 characters. Words in labels never reach 22 characters in a row.
const ID_SHAPED = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function findIdShaped(value) {
  return ID_SHAPED.test(typeof value === 'string' ? value : JSON.stringify(value));
}

export function validateClickLog(log) {
  const errors = [];
  const bad = (m) => errors.push(m);
  if (!log || typeof log !== 'object') return ['log is not an object'];
  if (log.schema !== SCHEMA) bad(`schema must be ${SCHEMA}`);
  if (typeof log.take !== 'string' || !log.take) bad('take must be a non-empty string');
  if (!log.viewport || log.viewport.width !== FRAME.width || log.viewport.height !== FRAME.height) {
    bad('viewport must be 1920x1080');
  }
  if (!isNum(log.timeOriginEpochMs)) bad('timeOriginEpochMs must be a number');
  if (!Array.isArray(log.clicks)) bad('clicks must be an array');
  if (!Array.isArray(log.commands)) bad('commands must be an array');
  if (errors.length) return errors;

  let last = -Infinity;
  log.clicks.forEach((c, i) => {
    const p = `clicks[${i}]`;
    if (![c.t, c.x, c.y].every(isNum)) bad(`${p}: t, x, y must be numbers`);
    if (typeof c.label !== 'string') bad(`${p}: label must be a string`);
    const b = c.box;
    if (!b || ![b.x, b.y, b.width, b.height].every(isNum)) {
      bad(`${p}: box needs x, y, width, height`);
    } else if (b.x < 0 || b.y < 0 || b.width <= 0 || b.height <= 0 ||
      b.x + b.width > FRAME.width || b.y + b.height > FRAME.height) {
      bad(`${p}: box is outside ${FRAME.width}x${FRAME.height}`);
    }
    if (isNum(c.t)) {
      if (c.t <= last) bad(`${p}: time does not increase`);
      last = c.t;
    }
  });

  last = -Infinity;
  log.commands.forEach((c, i) => {
    const p = `commands[${i}]`;
    if (!isNum(c.t)) bad(`${p}: t must be a number`);
    if (!isNum(c.responseEnd)) bad(`${p}: responseEnd (response time) is missing`);
    else if (isNum(c.t) && c.responseEnd < c.t) bad(`${p}: responseEnd is before t`);
    if (isNum(c.t)) {
      if (c.t <= last) bad(`${p}: time does not increase`);
      last = c.t;
    }
  });

  if (findIdShaped(log)) bad('a 22-character ID-shaped string appears in the log');
  return errors;
}
