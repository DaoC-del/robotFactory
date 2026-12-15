import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from '@rf/common';

const NAME = /^[a-z][a-z0-9-]{1,31}$/;

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Creates services/<name> from templates/service and wires it into the build and the core's dependencies. */
export function scaffoldService(root: string, name: string, say: (l: string) => void = (l) => process.stdout.write(`${l}\n`)): void {
  if (!NAME.test(name)) throw new ConfigError('service name must match [a-z][a-z0-9-]{1,31}');
  const tpl = path.join(root, 'templates/service');
  const dest = path.join(root, 'services', name);
  if (!fs.existsSync(tpl)) throw new ConfigError('templates/service not found (run from the repository root)');
  if (fs.existsSync(dest)) throw new ConfigError(`services/${name} already exists`);

  for (const [from, to] of [
    ['package.json.tpl', 'package.json'],
    ['tsconfig.json.tpl', 'tsconfig.json'],
    ['src/index.ts.tpl', 'src/index.ts'],
    ['test/service.test.ts.tpl', 'test/service.test.ts'],
  ] as const) {
    const target = path.join(dest, to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, fs.readFileSync(path.join(tpl, from), 'utf8').replaceAll('__NAME__', name));
  }

  const rootTsconfig = path.join(root, 'tsconfig.json');
  const ts = readJson(rootTsconfig) as { references: { path: string }[] };
  ts.references.splice(ts.references.length - 1, 0, { path: `services/${name}` });
  writeJson(rootTsconfig, ts);

  const coreTsconfig = path.join(root, 'apps/core/tsconfig.json');
  const cts = readJson(coreTsconfig) as { references: { path: string }[] };
  cts.references.push({ path: `../../services/${name}` });
  writeJson(coreTsconfig, cts);

  const corePkg = path.join(root, 'apps/core/package.json');
  const pkg = readJson(corePkg) as { dependencies: Record<string, string> };
  pkg.dependencies[`@rf/svc-${name}`] = '*';
  writeJson(corePkg, pkg);

  say(`created services/${name}`);
  say(`next: npm install && edit services/${name}/src/index.ts, then add "${name}" to SERVICES in .env`);
}
