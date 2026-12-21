/**
 * src/app/races/_components/RaceAlbumLinks.tsx — 「更多相簿」按鈕列（§4.D／§9.3）
 *
 * Owner：方砚（frontend-engineer）
 *
 * 抽自賽事詳情頁原本的「更多相簿」markup：`event_album_links`（0–5 筆），
 * 排在主相簿大按鈕下面。所有連結一律外開新視窗——主流雲相簿的
 * X-Frame-Options 都擋 iframe，嵌入只會得到空白框（方案 §3.1 定案）。
 * 無連結 → 整段唔渲染（唔留空標題）。
 */

import { ExternalLink } from "lucide-react";
import type { RaceAlbumLink } from "../_data";

export function RaceAlbumLinks({ links }: { links: RaceAlbumLink[] }) {
  if (links.length === 0) return null;
  return (
    <div className="mt-4" data-album-links>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-white/45">
        更多相簿
      </p>
      <ul className="mt-3 flex flex-wrap gap-2">
        {links.map((link) => (
          <li key={link.id} className="min-w-0">
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="slab inline-flex min-h-11 max-w-full items-center gap-1.5 border border-white/15 bg-white/[0.03] px-4 py-2 text-sm text-white/80 transition hover:border-white/40 hover:text-white"
            >
              <span className="min-w-0 truncate">{link.label}</span>
              <ExternalLink size={13} aria-hidden className="flex-none" />
              <span className="sr-only">（另開新視窗）</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
