import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Cordis 4.3.0 (DSH 0.4.0-rc.2) exposes plugin(); newer versions prefer use().
export function mount(ctx, ...args) {
  return typeof ctx.use === 'function' ? ctx.use(...args) : ctx.plugin(...args)
}

// Exercise the same peer lookup as DSH, scoped to the test process and a temporary tree.
export async function profileLoader(t, dir) {
  const installAnchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
  const cli = createRequire(installAnchor)
  const load = name => import(pathToFileURL(cli.resolve(name)).href)
  const { Context } = await load('@deepseek-ai/cordis')
  const { createRuntimeResolution, PluginPackages } = await load('@deepseek-ai/dsh-app-boot')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const resolution = await createRuntimeResolution({
    installAnchor, home: dirname(dirname(dir)), profile: { dir, layers: [], skippedBundles: [] },
  })
  await mount(ctx, PluginPackages, { resolution })
  const req = createRequire(join(dir, 'package.json'))
  return name => import(pathToFileURL(req.resolve(name)).href)
}
