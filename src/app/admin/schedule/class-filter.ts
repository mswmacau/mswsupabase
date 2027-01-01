/**
 * src/app/admin/schedule/class-filter.ts — 班表「可開場次」的課程過濾
 *
 * 為什麼要有這一層（docs/plan-20270101-hyrox-outdoor-flow.md §2.2）：
 *   `Hyrox (Outdoor)`（training_classes.slug = 'hyrox-outdoor'）是 **events 表的
 *   HYROX 戶外活動**，不是班表課程。後台班表開出來的場次寫進 training_sessions，
 *   而 /hyrox 讀的是 events（series='hyrox'）——兩張表沒有關聯，所以在
 *   「新增場次／批量生成」揀到 Hyrox (Outdoor) 等於開了一場前台 /hyrox 永遠看不到的
 *   場次。站主要求：只有 /admin/events?tab=hyrox 可以上架 HYROX 戶外活動。
 *
 * 用 slug 而不用 category：
 *   `category === 'outdoor'` 是「戶外課」整個分類，日後真的想再開戶外專場班堂時會被
 *   一併封掉。只封 slug='hyrox-outdoor' 這一列，語意準確、要還原只需改一行
 *   （或見方案 §2.2 第 2 步的 DB is_active 停用，兩者互相獨立）。
 *
 * 只在「揀課程開場次」的兩個下拉（SessionFormDialog / BatchGenerateDialog）與其
 * 預設選中邏輯使用。**不要**在 ScheduleManager 的 setClasses 一次過濾：
 * `classes` 同時餵「課程項目管理」（ClassManager），站主要仍然見到該課程才可以
 * 自行停用／改回。
 */

import type { TrainingClass } from "./api";

/** 這個課程可否在後台班表開場次（false = HYROX 戶外活動，走 events 表） */
export function isCalendarClass(c: TrainingClass): boolean {
  return c.slug !== "hyrox-outdoor";
}
