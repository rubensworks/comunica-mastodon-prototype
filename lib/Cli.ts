import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import * as Path from 'node:path';
import { parseArgs } from 'node:util';
import { DeploymentChecker } from './DeploymentChecker';
import { NginxConfig } from './NginxConfig';
import { SiteLoader, USERNAME_REGEX } from './Site';
import { SiteBuilder, USER_AGENT } from './SiteBuilder';
import { SiteGenerator } from './SiteGenerator';

export const USAGE = `activitypub-static publishes fediverse profiles as static ActivityPub files.

Usage:
  activitypub-static build [site] [--out dist] [--offline]
      Build the site directory (default: .) into files to serve.
      Handles are looked up with WebFinger once, and kept in handles.json.
  activitypub-static new <username> [text] [--site .]
      Create a post for an actor, published now, and print its file name.
  activitypub-static nginx [site] --root <directory> [--max-age 60]
      Print the nginx configuration that serves a build copied to the given directory.
  activitypub-static check <handle>
      Check a deployed profile the way Mastodon and browser clients read it.
`;

export interface ICliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * The command line interface.
 */
export class Cli {
  public static async run(args: string[], io: ICliIo): Promise<number> {
    try {
      return await Cli.runCommand(args, io);
    } catch (error: unknown) {
      io.stderr(`${(<Error> error).message}\n`);
      return 1;
    }
  }

  protected static async runCommand(args: string[], io: ICliIo): Promise<number> {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        out: { type: 'string', default: 'dist' },
        offline: { type: 'boolean', default: false },
        site: { type: 'string', default: '.' },
        root: { type: 'string' },
        'max-age': { type: 'string', default: '60' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    const [ command, ...rest ] = positionals;
    if (values.help || !command) {
      io.stdout(USAGE);
      return values.help ? 0 : 1;
    }
    switch (command) {
      case 'build':
        return Cli.build(rest[0] ?? '.', values.out, values.offline, io);
      case 'new':
        return Cli.newPost(values.site, rest, io);
      case 'nginx':
        return Cli.nginx(rest[0] ?? '.', values.root, values['max-age'], io);
      case 'check':
        return Cli.check(rest[0], io);
      default:
        throw new Error(`Unknown command ${command}\n\n${USAGE}`);
    }
  }

  protected static async build(site: string, out: string, offline: boolean, io: ICliIo): Promise<number> {
    const result = await SiteBuilder.build({
      siteDirectory: site,
      outputDirectory: out,
      offline,
      fetch: io.fetch,
      warn: message => io.stderr(`Warning: ${message}\n`),
    });
    for (const actor of result.site.actors) {
      io.stdout(`${SiteGenerator.handle(result.site, actor)}: ${actor.posts.length} post${actor.posts.length === 1 ? '' : 's'}\n`);
    }
    io.stdout(`Wrote ${result.files} files to ${out}\n`);
    return 0;
  }

  /**
   * A file name for a post, from the date and the first words of its text.
   * @param date The publication date.
   * @param text The text of the post.
   */
  public static slug(date: Date, text: string): string {
    const words = text
      .normalize('NFKD')
      .replaceAll(/[\u0300-\u036F]/gu, '')
      .toLowerCase()
      .replaceAll(/https?:\/\/\S+|[@#]\S+/gu, '')
      .split(/[^a-z0-9]+/u)
      .filter(Boolean)
      .slice(0, 5);
    return [ date.toISOString().slice(0, 10), ...words ].join('-');
  }

  protected static newPost(site: string, [ username, ...words ]: string[], io: ICliIo): number {
    if (!username || !USERNAME_REGEX.test(username)) {
      throw new Error(`Give the username of an actor, such as: activitypub-static new alice "Hello"`);
    }
    const actorDirectory = Path.join(site, 'actors', username);
    if (!existsSync(Path.join(actorDirectory, 'profile.yml'))) {
      throw new Error(`No actor ${username}: ${Path.join(actorDirectory, 'profile.yml')} does not exist`);
    }
    const text = words.join(' ');
    const date = (io.now ?? (() => new Date()))();
    const published = SiteGenerator.date(new Date(Math.floor(date.getTime() / 1000) * 1000));
    const directory = Path.join(actorDirectory, 'posts');
    mkdirSync(directory, { recursive: true });
    const slug = Cli.slug(date, text);
    let file = Path.join(directory, `${slug}.md`);
    for (let index = 2; existsSync(file); index++) {
      file = Path.join(directory, `${slug}-${index}.md`);
    }
    writeFileSync(file, `---\npublished: ${published}\n---\n${text}\n`);
    io.stdout(`${file}\n`);
    return 0;
  }

  protected static nginx(site: string, root: string | undefined, maxAge: string, io: ICliIo): number {
    if (!root) {
      throw new Error('Give the directory the build is copied to on the server, such as --root /var/www/activitypub');
    }
    if (!/^\d+$/u.test(maxAge)) {
      throw new Error('--max-age must be a number of seconds');
    }
    io.stdout(NginxConfig.generate(SiteLoader.load(site), { root, maxAge: Number(maxAge) }));
    return 0;
  }

  protected static async check(handle: string | undefined, io: ICliIo): Promise<number> {
    if (!handle) {
      throw new Error('Give a handle to check, such as: activitypub-static check @alice@example.org');
    }
    const checker = new DeploymentChecker({
      fetch: io.fetch,
      userAgent: USER_AGENT,
      report: check => io.stdout(`${check.ok ? '✓' : (check.warning ? '!' : '✗')} ${check.name}: ${check.detail}\n`),
    });
    return await checker.check(handle) ? 0 : 1;
  }
}
