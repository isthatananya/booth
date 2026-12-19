// Builds a plain-text transcript and hands it to the browser as a download.
export function downloadTranscript(opts: {
  roomName: string;
  slug: string;
  langLabel: string;
  langCode: string;
  lines: string[];
}) {
  const d = new Date(); // local date, not UTC: a talk at 1 AM IST is dated that day
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const body = [
    `${opts.roomName} — ${opts.langLabel}`,
    `Booth room ${opts.slug}, exported ${date}`,
    "",
    ...(opts.lines.length ? opts.lines : ["(No captions in this language yet.)"]),
    "",
  ].join("\n");
  const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `booth-${opts.slug}-${opts.langCode}-${date}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
