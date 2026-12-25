const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const SKILLS_DIRS = [
  path.join(__dirname, '..', '.gemini', 'skills'),
  path.join(__dirname, '..', '.claude', 'skills'),
];
const VALIDATOR = '@google/gemini-cli/bundle/builtin/skill-creator/scripts/validate_skill.cjs';

// Runs a command that prints a directory. A missing tool, or one that doesn't
// know gemini-cli, just means that install isn't there.
function dirFrom(command) {
  try {
    return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

// The npm install comes first because it's the pinned one. Homebrew disabled its
// formula on 2026-12-18, but machines that installed it earlier still have it.
const npmRoot = dirFrom('npm root -g');
const brewPrefix = dirFrom('brew --prefix gemini-cli');
const candidates = [
  npmRoot && path.join(npmRoot, VALIDATOR),
  brewPrefix && path.join(brewPrefix, 'libexec/lib/node_modules', VALIDATOR),
].filter(Boolean);
const VALIDATOR_PATH = candidates.find(file => fs.existsSync(file));

// The path is inside gemini-cli's package, so a release can move it. Say so
// once, rather than reporting every skill as failing validation.
if (!VALIDATOR_PATH) {
  console.error("❌ gemini-cli's skill validator not found. Install it with `mise run install:gemini-cli`; if gemini-cli is installed, an upgrade may have moved it. Looked in:");
  candidates.forEach(file => console.error(`   ${file}`));
  process.exit(1);
}

console.log('🔍 Starting Skill Validation Suite...\n');

const skills = SKILLS_DIRS.flatMap(skillsDir => {
  if (!fs.existsSync(skillsDir)) return [];
  return fs.readdirSync(skillsDir)
    .filter(file => fs.statSync(path.join(skillsDir, file)).isDirectory())
    .map(file => path.join(skillsDir, file));
});

let failed = false;

skills.forEach(skillPath => {
  const skill = path.relative(path.join(__dirname, '..'), skillPath);
  console.log(`Testing [${skill}]...`);
  
  try {
    execSync(`node ${VALIDATOR_PATH} ${skillPath}`, { stdio: 'inherit' });
    console.log(`✅ ${skill} passed validation.\n`);
  } catch (error) {
    console.error(`❌ ${skill} failed validation.\n`);
    failed = true;
  }
});

if (failed) {
  console.error('🚨 Validation failed for one or more skills.');
  process.exit(1);
} else {
  console.log('🎉 All skills are valid!');
  process.exit(0);
}
