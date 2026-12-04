/**
 * The loop works on its own by default. Most tests were written for the
 * researcher-reviews-each-step mode and pin it here: a settings file that does
 * not name autonomous mode reads as having it off. Tests of autonomous mode set
 * it explicitly, and the defaults have tests of their own.
 */
const fs = require('node:fs');
const path = require('node:path');

const SETTINGS = '.research-assistant-loop/settings.json';
const MANUAL = { autonomy: { enabled: false } };

function pinned(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return text; }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.autonomy === undefined) return JSON.stringify({ ...parsed, ...MANUAL });
  return text;
}

/** Wrap in-memory loop files so the settings file reads as manual unless it says otherwise. */
function pinManual(files) {
  const read = files.readFile;
  files.readFile = async (file) => {
    if (file !== SETTINGS) return read(file);
    let text;
    try { text = await read(file); } catch { text = '{}'; }
    return pinned(text);
  };
  return files;
}

/** Pin a project on disk to manual mode, keeping any settings it already has. */
function pinManualOnDisk(root) {
  const file = path.join(root, SETTINGS);
  let text = '{}';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pinned(text));
}

module.exports = { pinManual, pinManualOnDisk, MANUAL };
