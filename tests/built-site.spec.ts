// Upgrade-safety suite: runs against the BUILT site (playwright.config builds + previews it).
// Outline snapshots live in tests/__snapshots__; a framework upgrade that changes rendering shows
// up as a reviewable text diff. Re-record deliberately with: npx playwright test --update-snapshots
import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// Routes come from the build output; the committed route-list snapshot catches a page vanishing.
const routes = walk(dist)
  .filter((f) => f.endsWith('index.html'))
  .map((f) => '/' + path.relative(dist, path.dirname(f)).split(path.sep).join('/'))
  .map((r) => (r === '/' ? r : r + '/'))
  .sort();
const sitePages = routes.filter((r) => !r.startsWith('/admin'));

const isLocal = (u: string) => u.startsWith('/') && !u.startsWith('//');
const strip = (u: string) => u.split('#')[0].split('?')[0];

test('route list is stable', () => {
  expect(routes.join('\n') + '\n').toMatchSnapshot('routes.txt');
});

test('sitemap lists every site page', () => {
  const index = readFileSync(path.join(dist, 'sitemap-index.xml'), 'utf-8');
  expect(index).toContain('https://www.procitylasers.com/sitemap-0.xml');
  const urls = [...readFileSync(path.join(dist, 'sitemap-0.xml'), 'utf-8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(urls.map((u) => new URL(u).pathname).sort()).toEqual(sitePages);
});

test.describe('per-page', () => {
  for (const route of sitePages) {
    test(route, async ({ page, request }) => {
      const res = await page.goto(route);
      expect(res?.status()).toBe(200);

      // SEO / social tags
      const canonical = `https://www.procitylasers.com${route}`;
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', canonical);
      await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', canonical);
      expect(await page.title()).toMatch(/Pro City Laser Removal and Restoration/);
      expect(await page.locator('meta[name=description]').getAttribute('content')).toBeTruthy();
      expect(await page.locator('meta[property="og:title"]').getAttribute('content')).toBeTruthy();
      expect(await page.locator('meta[property="og:description"]').getAttribute('content')).toBeTruthy();

      // Accessibility sanity
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('main')).toHaveCount(1);
      const noAlt = await page.locator('img:not([alt])').count();
      expect(noAlt, 'images without alt attribute').toBe(0);
      const unnamed = await page.locator('a[href]').evaluateAll((as) =>
        as.filter((a) => !(a.textContent || '').trim() && !a.getAttribute('aria-label') && !a.querySelector('img[alt]:not([alt=""])')).map((a) => a.outerHTML.slice(0, 80)));
      expect(unnamed, 'links without accessible name').toEqual([]);

      // Broken internal links and missing local assets
      const refs = await page.evaluate(() => {
        const out: string[] = [];
        document.querySelectorAll('[href],[src]').forEach((e) => out.push((e.getAttribute('href') ?? e.getAttribute('src'))!));
        document.querySelectorAll('[srcset]').forEach((e) => e.getAttribute('srcset')!.split(',').forEach((s) => out.push(s.trim().split(/\s+/)[0])));
        return out;
      });
      const local = [...new Set(refs.filter(isLocal).map(strip))].filter(Boolean);
      const bad: string[] = [];
      for (const u of local) {
        const r = await request.get(u);
        if (r.status() !== 200) bad.push(`${u} -> ${r.status()}`);
      }
      expect(bad).toEqual([]);

      // DOM outline: headings, landmarks, internal link list (hashed asset URLs excluded)
      const outline = await page.evaluate(() => {
        const lines: string[] = [];
        const links: string[] = [];
        const walker = document.body.querySelectorAll('h1,h2,h3,h4,header,nav,main,footer,aside,section[aria-label],section[aria-labelledby],form,a[href]');
        walker.forEach((e) => {
          const t = e.tagName.toLowerCase();
          const text = (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
          if (t === 'a') {
            const h = e.getAttribute('href')!;
            if (!h.startsWith('/_astro/')) links.push(`link ${h} "${text}"`);
          } else if (/^h\d$/.test(t)) lines.push(`${t} "${text}"`);
          else lines.push(`<${t}${e.getAttribute('aria-label') ? ` aria-label="${e.getAttribute('aria-label')}"` : ''}>`);
        });
        // links sorted: getCollection() order depends on the filesystem, so card order differs between machines
        return [...lines, ...links.sort()].join('\n') + '\n';
      });
      expect(outline).toMatchSnapshot(`outline${route === '/' ? '/index' : route.replace(/\/$/, '')}.txt`);
    });
  }
});

test('rendered text of a few pages is stable', async ({ page }) => {
  // Catches markdown/content-collection and component rendering changes beyond the outline.
  const out: string[] = [];
  for (const r of ['/', '/about/', '/privacy-policy/', '/services/graffiti/', '/contact/']) {
    await page.goto(r);
    const t = await page.locator('main').innerText();
    out.push(`## ${r}\n${t.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim()}\n`);
  }
  expect(out.join('\n')).toMatchSnapshot('main-text.txt');
});

test('Tailwind and design tokens are applied', async ({ page }) => {
  await page.goto('/');
  const props = ['color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'paddingTop', 'display'] as const;
  const targets: Array<[string, string]> = [['body', 'body'], ['h1', 'h1'], ['main h2', 'main h2'], ['header', 'header'], ['footer', 'footer'], ['main a', 'main a[href]']];
  const lines: string[] = [];
  for (const [name, sel] of targets) {
    const s = await page.locator(sel).first().evaluate((el, ps) => {
      const cs = getComputedStyle(el);
      return ps.map((p) => `${p}: ${(cs as any)[p]}`);
    }, [...props]);
    lines.push(`${name}\n  ${s.join('\n  ')}`);
  }
  const rootVars = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return ['--color-neutral-dark', '--color-neutral-light', '--color-accent', '--color-surface-dark'].map((v) => `${v}: ${cs.getPropertyValue(v).trim()}`);
  });
  expect(lines.join('\n') + '\n' + rootVars.join('\n') + '\n').toMatchSnapshot('computed-styles.txt');
  // Tailwind utility classes must have generated CSS (not left as unstyled class names)
  const css = walk(path.join(dist, '_astro')).filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf-8')).join('');
  expect(css).toMatch(/\.flex\{|\.flex\s*\{/);
  expect(css).not.toContain('@tailwind');
});

test.describe('netlify config', () => {
  const toml = readFileSync(path.join(root, 'netlify.toml'), 'utf-8');

  test('build settings and headers unchanged', () => {
    expect(toml).toMatch(/command = "npm run build"/);
    expect(toml).toMatch(/publish = "dist"/);
    const headers = Object.fromEntries([...toml.matchAll(/^\s*([A-Za-z-]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]));
    expect(headers).toMatchObject({
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
  });

  test('_redirects is well-formed and published', () => {
    const file = path.join(dist, '_redirects');
    expect(existsSync(file)).toBe(true);
    const rules = readFileSync(file, 'utf-8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      const [from, to, status] = rule.trim().split(/\s+/);
      expect(from, rule).toMatch(/^(\/|https?:\/\/)/);
      expect(to, rule).toMatch(/^(\/|https?:\/\/)/);
      expect(status, rule).toMatch(/^\d{3}!?$/);
      // internal targets must exist in the build; external ones (our own domain) just must parse
      if (to.startsWith('/')) {
        const t = strip(to).replace(/:splat$/, '');
        expect(existsSync(path.join(dist, t)) || existsSync(path.join(dist, t, 'index.html')), `redirect target ${to}`).toBe(true);
      } else {
        expect(() => new URL(to.replace(':splat', ''))).not.toThrow();
      }
    }
  });

  test('robots.txt and favicon are published', () => {
    expect(readFileSync(path.join(dist, 'robots.txt'), 'utf-8')).toContain('Disallow: /admin/');
    expect(existsSync(path.join(dist, 'favicon.svg'))).toBe(true);
  });
});
