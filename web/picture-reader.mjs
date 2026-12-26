// `window.__t` on the page of a browser check: reads the pixels of a screenshot
// of `window.__view`.

export async function installPictureReader(page) {
  await page.evaluate(() => {
    const v = window.__view;
    window.__t = {
      ratio: () => document.querySelector("canvas").width / document.querySelector("canvas").getBoundingClientRect().width,
      shot: async () => {
        const bmp = await createImageBitmap(await v.screenshot({ labels: false }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext("2d");
        g.drawImage(bmp, 0, 0);
        return { w: bmp.width, h: bmp.height, d: g.getImageData(0, 0, bmp.width, bmp.height).data };
      },
      px: (s, wx, wy) => {
        const p = v.worldToScreen(wx, wy);
        const x = Math.round(p.x * window.__t.ratio()), y = Math.round(p.y * window.__t.ratio());
        const i = (y * s.w + x) * 4;
        return [s.d[i], s.d[i + 1], s.d[i + 2]];
      },
      lit: (s) => { let n = 0; for (let i = 0; i < s.d.length; i += 4) if (s.d[i] !== s.d[0] || s.d[i + 1] !== s.d[1] || s.d[i + 2] !== s.d[2]) n++; return n; },
      same: (a, b) => a.d.length === b.d.length && a.d.every((x, i) => x === b.d[i]),
    };
  });
}
