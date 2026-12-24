const fs = require('node:fs');
const os = require('node:os');

// db-test installs the root-owned receipt only after checking the container.
exports.managedVM = function managedVM() {
  try {
    if (process.env.GITHUB_ACTIONS !== undefined || process.env.CI !== 'true' ||
        process.platform !== 'linux' || !process.getuid() ||
        !fs.existsSync('/.dockerenv') || fs.existsSync('/var/run/docker.sock')) return false;
    const receipt = '/run/carelink/verified';
    const host = os.hostname();
    const stat = fs.lstatSync(receipt);
    const parent = fs.lstatSync('/run/carelink');
    return /^carelink-[a-f0-9]{32}$/.test(host) &&
      parent.isDirectory() && parent.uid === 0 && !(parent.mode & 0o022) &&
      stat.isFile() && stat.uid === 0 && !(stat.mode & 0o022) &&
      fs.readFileSync(receipt,'utf8') === host &&
      fs.lstatSync('/run/carelink/fixture/sql').isSocket() &&
      fs.readFileSync('/proc/mounts','utf8').split('\n').some(line => /^\S+ \/ \S+ ro,/.test(line)) &&
      !/^\S+\s+00000000\s/m.test(fs.readFileSync('/proc/net/route','utf8'));
  } catch { return false; }
};
