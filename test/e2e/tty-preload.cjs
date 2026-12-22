// Simuliertes TTY für E2E-Tests: isTTY, feste Größe, Raw-Mode-Stub und
// Resize-Steuerung über eine Datei (Windows Terminal kann im Test nichts
// maximieren). Wird per NODE_OPTIONS=--require vor dem CLI-Start geladen.
const fs = require("node:fs");

const columns = Number(process.env.OPENKOT_E2E_COLUMNS || 80);
const rows = Number(process.env.OPENKOT_E2E_ROWS || 24);

Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
process.stdout.columns = columns;
process.stdout.rows = rows;
process.stdin.setRawMode = () => process.stdin;
process.stdin.isRaw = false;

// Resize-Steuerung: Die Test-Harness schreibt "160x45" in die Datei.
const resizeFile = process.env.OPENKOT_E2E_RESIZE_FILE;
if (resizeFile) {
  let last = "";
  const timer = setInterval(() => {
    try {
      const value = fs.readFileSync(resizeFile, "utf8").trim();
      if (!value || value === last) return;
      last = value;
      const [nextColumns, nextRows] = value.split("x").map(Number);
      if (!nextColumns || !nextRows) return;
      process.stdout.columns = nextColumns;
      process.stdout.rows = nextRows;
      process.stdout.emit("resize");
    } catch {
      // Datei noch nicht da – nächster Tick.
    }
  }, 25);
  timer.unref();
}

// Stiller Resize (Windows Terminal beim Maximieren): Größe ändern, aber
// bewusst KEIN resize-Event feuern – die App muss das per Watchdog merken.
const silentResizeFile = process.env.OPENKOT_E2E_SILENT_RESIZE_FILE;
if (silentResizeFile) {
  let lastSilent = "";
  const silentTimer = setInterval(() => {
    try {
      const value = fs.readFileSync(silentResizeFile, "utf8").trim();
      if (!value || value === lastSilent) return;
      lastSilent = value;
      const [nextColumns, nextRows] = value.split("x").map(Number);
      if (!nextColumns || !nextRows) return;
      process.stdout.columns = nextColumns;
      process.stdout.rows = nextRows;
    } catch {
      // Datei noch nicht da – nächster Tick.
    }
  }, 25);
  silentTimer.unref();
}

// Unbehandelte Promise-Fehler sammeln: Der E2E-Test prüft die Datei am Ende.
const rejectionFile = process.env.OPENKOT_E2E_REJECTION_FILE;
if (rejectionFile) {
  process.on("unhandledRejection", (reason) => {
    try {
      fs.appendFileSync(rejectionFile, `${reason && reason.stack ? reason.stack : String(reason)}\n`);
    } catch {
      // Marker-Datei nicht schreibbar – Test prüft dann eine leere Datei.
    }
  });
}
