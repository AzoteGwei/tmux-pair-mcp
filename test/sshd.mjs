// Starts a private sshd and a slow proxy in front of it, for tests on this machine only.
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const has = (c) => { try { return execFileSync("sh", ["-c", `command -v ${c} || ls /usr/sbin/${c}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
export const available = !!has("sshd") && !!has("ssh");
export async function start(delay = 20, extra = "") {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sshd-")), port = 20000 + Math.floor(Math.random() * 20000), slow = port + 1;
  for (const k of ["key", "host", "wrong"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", `${d}/${k}`]);
  fs.copyFileSync(`${d}/key.pub`, `${d}/auth`); fs.chmodSync(`${d}/auth`, 0o600); if (process.getuid() === 0) fs.mkdirSync("/run/sshd", { recursive: true });
  fs.writeFileSync(`${d}/sshd.conf`, `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${d}/host\nAuthorizedKeysFile ${d}/auth\nStrictModes no\nPidFile none\nMaxSessions 20\n${extra}\n`);
  const user = os.userInfo().username, common = `  HostName 127.0.0.1\n  User ${user}\n  IdentitiesOnly yes\n  UserKnownHostsFile ${d}/kh\n  LogLevel ERROR\n`;
  fs.writeFileSync(`${d}/config`, `Host slow\n  Port ${slow}\n  IdentityFile ${d}/key\n  StrictHostKeyChecking accept-new\n${common}Host denied\n  Port ${port}\n  IdentityFile ${d}/wrong\n  StrictHostKeyChecking accept-new\n${common}Host unknown\n  Port ${port}\n  IdentityFile ${d}/key\n  StrictHostKeyChecking yes\n${common.replace("/kh", "/none")}`);
  const sshd = spawn(has("sshd"), ["-D", "-f", `${d}/sshd.conf`], { stdio: "ignore" });
  const net = spawn("node", [new URL("proxy.mjs", import.meta.url).pathname, slow, port, delay], { stdio: ["pipe", "pipe", "inherit"] });
  await new Promise((r) => net.stdout.once("data", r)); await new Promise((r) => setTimeout(r, 400));
  return { config: `${d}/config`, cut: () => net.kill("SIGUSR2"), freeze: () => net.stdin.write("freeze\n"), thaw: () => net.stdin.write("thaw\n"), down: () => net.kill(), stop: () => { net.kill("SIGKILL"); sshd.kill(); fs.rmSync(d, { recursive: true, force: true }); } };
}
