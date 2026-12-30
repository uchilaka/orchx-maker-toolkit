// Commands behind /playbook. `run` takes everything it touches outside the file system as
// arguments, so the tests can stand in for gh, Notion and the diagram export.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, PlaybookError } from './config.mjs';
import { problems } from './document.mjs';
import { draftPath, find } from './library.mjs';
import { destinations, publish, recordArtifact } from './publish.mjs';
import { setup } from './setup.mjs';

export const USAGE = `usage: playbook.mjs <command>
  find WORDS…                      matching playbooks, best first (exit 1: none)
  where TITLE [--scope user]       the file a new playbook goes in
  check FILE                       what would stop it from being published (exit 1: something)
  destinations                     where it can be published, and which are ready
  setup NAME --type T [--parent ID --token-env VAR | --path DIR | --url URL]
                                   add a destination to the config (notion, gist, folder,
                                   manual, artifact)
  publish FILE --to NAME [--commit] [--overwrite]
                                   preview, or publish with --commit
                                   (exit 1: check failed, 3: the published copy was edited)
  record FILE --to NAME --id ID --url URL
                                   bind an artifact the agent saved to this draft`;

export async function run(argv, ctx) {
  const { print, env, cwd } = ctx;
  try {
    const { values, positionals: [command, ...rest] } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        scope: { type: 'string' }, to: { type: 'string' }, commit: { type: 'boolean' }, overwrite: { type: 'boolean' },
        type: { type: 'string' }, parent: { type: 'string' }, 'token-env': { type: 'string' }, path: { type: 'string' },
        url: { type: 'string' }, note: { type: 'string' }, kind: { type: 'string' },
        dir: { type: 'string' }, token_env: { type: 'string' }, public: { type: 'boolean' }, id: { type: 'string' },
      },
    });
    const config = loadConfig(env);
    const file = () => {
      const f = path.resolve(cwd, rest[0] ?? '');
      if (!rest[0] || !fs.statSync(f, { throwIfNoEntry: false })?.isFile()) throw new PlaybookError(`no such file: ${rest[0] ?? '(none given)'}`);
      return f;
    };
    // Read once per command: the scan below and the publish that follows must see the same
    // bytes, or a file edited in between could pass a check it was never published on.
    const read = (f) => fs.readFileSync(f, 'utf8');
    const failures = (text) => {
      const list = problems(text, config);
      list.forEach((p) => print(p));
      return list.length;
    };

    switch (command) {
      case 'find': {
        const matches = find(rest, { cwd, env, config });
        matches.slice(0, 10).forEach((m) => print(`${m.score}\t${m.title}\t${m.file}`));
        return matches.length ? 0 : 1;
      }
      case 'where': {
        if (![undefined, 'user', 'project'].includes(values.scope)) throw new PlaybookError('--scope is user or project');
        const title = rest.join(' ');
        if (!title.trim()) throw new PlaybookError('give the playbook a title');
        print(draftPath(title, { scope: values.scope, cwd, env, config }));
        return 0;
      }
      case 'check': {
        if (failures(read(file()))) return 1;
        print('Ready to publish.');
        return 0;
      }
      case 'destinations': {
        for (const d of destinations(config, ctx)) {
          const why = d.notReady();
          print(`${d.name} — ${d.about} — ${d.manual ? 'you paste it in' : why ? `not ready: ${why}` : 'ready'}`);
        }
        return 0;
      }
      case 'setup': {
        if (!values.type) throw new PlaybookError('setup needs --type. See: playbook.mjs setup NAME --type T [flags]');
        return setup(rest[0], { ...values, token_env: values['token-env'] ?? values.token_env }, { env, print });
      }
      case 'record': {
        const f = file();
        const known = destinations(config, ctx);
        const dest = known.find((d) => d.name === values.to);
        if (!dest) throw new PlaybookError(`no destination "${values.to ?? ''}". Known: ${known.map((d) => d.name).join(', ') || 'none'}`);
        return recordArtifact(f, dest, { id: values.id, url: values.url, env, print });
      }
      case 'publish': {
        // TODO(LAR-849): preview and --commit are separate runs, so what was approved isn't
        // provably what ships; bind --commit to a --expect <sha> printed by the preview.
        const f = file();
        const text = read(f);
        const known = destinations(config, ctx);
        const dest = known.find((d) => d.name === values.to);
        if (!dest) throw new PlaybookError(`no destination "${values.to ?? ''}". Known: ${known.map((d) => d.name).join(', ') || 'none'}`);
        if (failures(text)) {
          print('Nothing published. Fix these first.');
          return 1;
        }
        return await publish(f, dest, { ...ctx, text, commit: values.commit, overwrite: values.overwrite });
      }
      default:
        print(USAGE);
        return 2;
    }
  } catch (e) {
    // Only expected refusals print one line and exit 2. A TypeError is a bug:
    // let it reach Node so the stack prints instead of masquerading as usage.
    if (!(e instanceof PlaybookError)) throw e;
    print(`error: ${e.message}`);
    return 2;
  }
}
