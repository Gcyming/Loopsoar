import WebSocket from "ws";

const token = "smoketoken0123456789abcdef012345";
const ws = new WebSocket("ws://127.0.0.1:8899/ws/terminal?token=" + token + "&sessionId=shelltest");
const frames: string[] = [];
let terminalId: string | null = null;

const send = (obj: unknown): void => ws.send(JSON.stringify(obj));

ws.on("open", () => {
  console.log("OPEN");
  send({ type: "terminal.profiles", requestId: "p1" });
  send({ type: "terminal.open", requestId: "o1", sessionId: "shelltest" });
});

ws.on("message", (raw) => {
  const text = String(raw);
  let frame: Record<string, unknown>;
  try {
    frame = JSON.parse(text);
  } catch {
    return;
  }
  const type = frame.type as string;
  if (type === "terminal.profiles") {
    const profiles = (frame.profiles as { key: string; available: boolean }[]) ?? [];
    console.log("PROFILES:", profiles.filter((p) => p.available).map((p) => p.key).join(","));
  }
  if (type === "terminal.opened") {
    terminalId = (frame.terminal as { terminalId: string }).terminalId;
    console.log("OPENED", terminalId, (frame.terminal as { profile: string }).profile);
    setTimeout(() => send({ type: "terminal.input", terminalId, data: "echo hello-from-shell\r" }), 300);
    setTimeout(() => send({ type: "terminal.input", terminalId, data: "ls | wc -l\r" }), 900);
    setTimeout(() => send({ type: "terminal.input", terminalId, data: "echo $((6*7))\r" }), 1500);
    setTimeout(() => send({ type: "terminal.input", terminalId, data: "cd .. && pwd\r" }), 2100);
    setTimeout(() => {
      console.log("--- captured frames ---");
      console.log(frames.join(""));
      ws.close();
      process.exit(0);
    }, 3200);
  }
  if (type === "terminal.data") {
    frames.push(String(frame.data));
  }
  if (type === "terminal.error") {
    console.log("ERROR:", frame.code, frame.message);
  }
});

ws.on("error", (e) => console.log("WSERR", e.message));
setTimeout(() => {
  console.log("TIMEOUT");
  process.exit(1);
}, 8000);