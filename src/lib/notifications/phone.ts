/** "98460 00000", "098460…", "91 98460…" or "+91-98460…" → "+919846000000"; anything else → null. Safe in the browser. */
export function indianPhone(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  let d = raw.replace(/[\s\-().]/g, "");
  if (d.startsWith("+")) {
    if (!d.startsWith("+91")) return null;
    d = d.slice(3);
  } else if (/^0091\d{10}$/.test(d)) d = d.slice(4);
  else if (/^91\d{10}$/.test(d)) d = d.slice(2);
  else if (/^0\d{10}$/.test(d)) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
