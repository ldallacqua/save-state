/**
 * pnpm desktop:art
 *
 * Writes the pictures the splash opens with, `desktop/splash/art/`: the installer's room with its
 * light off, on, and gone gray, at the scales Windows draws at. The installer's own code draws them
 * (`desktop/installer/plugin/examples/preview.rs`), so the two windows are one scene. The app's icon
 * goes beside them, for Windows' contrast themes. Needs Rust. Run it again when the installer's scene
 * or the icon changes, and look at the pictures before committing them.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import sharp from 'sharp'

import { rustEnv } from './lib/rust-env.ts'

const OUT = resolve('desktop/splash/art')
const ROOMS = ['unlit', 'lit', 'failed'] as const
// Above 200%, the largest is drawn bigger: a sharper one would be half the weight of them all.
const SCALES = [1, 1.5, 2]

mkdirSync(OUT, { recursive: true })
const drawn = mkdtempSync(join(tmpdir(), 'desktop-art-'))
try {
  for (const scale of SCALES) {
    const { status } = spawnSync(
      'cargo',
      [
        ...['run', '--quiet', '--locked', '--example', 'preview'],
        ...['--manifest-path', 'desktop/installer/plugin/Cargo.toml'],
        ...['--', drawn, `${scale}`, 'room'],
      ],
      { stdio: 'inherit', env: rustEnv() },
    )
    if (status !== 0) throw new Error(`The installer's room at ${scale} could not be drawn`)
    for (const room of ROOMS) {
      const file = `room-${room}@${scale}x.webp`
      const { size } = await sharp(join(drawn, `${room}.png`))
        .webp({ quality: 90, effort: 6, smartSubsample: true })
        .toFile(join(OUT, file))
      console.log(`Wrote ${file}, ${Math.round(size / 1024)} KB`)
    }
  }
} finally {
  rmSync(drawn, { recursive: true, force: true })
}
copyFileSync(resolve('src/app/icon.svg'), join(OUT, 'icon.svg'))
