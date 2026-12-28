import { describe, expect, it } from "vitest";

import {
  MAX_SYSTEMS_CSV_ROWS,
  parseSystemsCsv,
} from "./systemsCsv";

describe("parseSystemsCsv", () => {
  it("maps every request field while preserving quoted secrets and multiline keys", () => {
    const privateKey = "-----BEGIN KEY-----\r\nline \"one\"\r\n-----END KEY-----";
    const source = [
      "\uFEFFname,host,username,port,distro,description,role,private_key,password,private_key_passphrase",
      `"web,01","192.0.2.10","deploy","2222","ubuntu","Primary, web","vuln-scan","${privateKey.replaceAll('"', '""')}","p""ass","phrase"`,
      "minimal,192.0.2.11,,,,,,,,",
    ].join("\r\n");

    expect(parseSystemsCsv(source)).toEqual([
      {
        name: "web,01",
        host: "192.0.2.10",
        username: "deploy",
        port: 2222,
        distro: "ubuntu",
        description: "Primary, web",
        role: "vuln-scan",
        private_key: privateKey,
        password: "p\"ass",
        private_key_passphrase: "phrase",
      },
      { name: "minimal", host: "192.0.2.11" },
    ]);
  });

  it("rejects malformed quoting without echoing a secret cell value", () => {
    const secret = "do-not-copy-this-password";
    expect(() => parseSystemsCsv(`name,host,password\nbroken,192.0.2.10,"${secret}`))
      .toThrow("Unclosed quoted field starting on line 2.");
    expect(() => parseSystemsCsv(`name,host,password\nbroken,192.0.2.10,"${secret}`))
      .not.toThrow(secret);
    expect(() => parseSystemsCsv("name,host\nbroken,192.0.2.10 trailing"))
      .not.toThrow();
    expect(() => parseSystemsCsv('name,host\n"broken"trailing,192.0.2.10'))
      .toThrow("Unexpected character after a closing quote on line 2.");
  });

  it("rejects invalid schema values and unsupported columns before submission", () => {
    expect(() => parseSystemsCsv("name,host\n,192.0.2.10"))
      .toThrow("CSV row 2: name is required.");
    expect(() => parseSystemsCsv("name,host,port\nbroken,192.0.2.10,22.5"))
      .toThrow("CSV row 2: port must be a whole number from 1 to 65535.");
    expect(() => parseSystemsCsv("name,host,private-key\nbroken,192.0.2.10,value"))
      .toThrow("Unknown CSV column: private-key.");
  });

  it("bounds each request to 500 nonblank system rows", () => {
    const rows = Array.from({ length: MAX_SYSTEMS_CSV_ROWS + 1 }, (_, index) => `system-${index},192.0.2.1`);
    expect(() => parseSystemsCsv(["name,host", ...rows].join("\n")))
      .toThrow("CSV import is limited to 500 system rows per request.");
    expect(parseSystemsCsv(["name,host", ...rows.slice(0, MAX_SYSTEMS_CSV_ROWS)].join("\n")))
      .toHaveLength(MAX_SYSTEMS_CSV_ROWS);
  });
});
