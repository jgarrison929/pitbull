// Incremental run log. Node block-buffers stdout when it is not a TTY, so a piped verify run
// shows nothing until exit. writeSync pushes each line to stdout and the log file immediately.
import { closeSync, openSync, writeSync } from "node:fs";

export function createRunLog(filePath) {
  const fd = filePath ? openSync(filePath, "a") : null;
  const write = (line) => {
    const text = String(line).endsWith("\n") ? String(line) : `${line}\n`;
    try {
      writeSync(1, text);
    } catch {
      /* stdout closed */
    }
    if (fd != null) writeSync(fd, text);
  };
  return {
    write,
    close() {
      if (fd != null) closeSync(fd);
    },
  };
}
