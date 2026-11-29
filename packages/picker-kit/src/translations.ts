// Hand-written catalogs for locales T3 does not ship (no paid translation, 2026-11-29). Keys are
// GT's hashes of the source strings the kit renders, as in apps/web's en.json; a test checks they
// still exist there. docs/work-picker-kit-1129.md lists each key's English source.
export const PICKER_KIT_CATALOGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  vi: {
    "2f77cc3105ddd7f8": "Nhà cung cấp",
    "4314e052a3524c51": "Yêu thích",
    "3b205a1c17c06fbd": "Yêu thích",
    b16ecc66f9dc0600: "{label}: Đã tắt trong cài đặt.",
    a2a2f2c9350c53c9: "{label}: Không khả dụng. {message}",
    "089043f7a037d2df": "{label}: Bị giới hạn. {message}",
    "265b9bcb1e4d29de": "{label}: Chưa sẵn sàng. {message}",
    bd84801775a23a37: "{label}: Không khả dụng.",
    ae0ce3cad2ae99ef: "{label}: Bị giới hạn.",
    afe27891aab8cf37: "{label}: Chưa sẵn sàng.",
    "60a0764e22592973": "Mô hình mới",
    "67daabe2b2e6e200": "Mới",
    "5c07d8f2e865bc06": "Không khả dụng",
    c87cfa43e7dd640d: "Bỏ khỏi yêu thích",
    "45fd74f7e1c728ba": "Thêm vào yêu thích",
    f59314a884aae1ff: "Mặc định",
    "1ed68d1bf9db2d7a": "Không có mức suy luận",
  },
  "zh-Hant": {
    "2f77cc3105ddd7f8": "提供者",
    "4314e052a3524c51": "收藏",
    "3b205a1c17c06fbd": "收藏",
    b16ecc66f9dc0600: "{label}：已在設定中停用。",
    a2a2f2c9350c53c9: "{label}：無法使用。{message}",
    "089043f7a037d2df": "{label}：受限。{message}",
    "265b9bcb1e4d29de": "{label}：尚未就緒。{message}",
    bd84801775a23a37: "{label}：無法使用。",
    ae0ce3cad2ae99ef: "{label}：受限。",
    afe27891aab8cf37: "{label}：尚未就緒。",
    "60a0764e22592973": "新模型",
    "67daabe2b2e6e200": "新",
    "5c07d8f2e865bc06": "無法使用",
    c87cfa43e7dd640d: "取消收藏",
    "45fd74f7e1c728ba": "加入收藏",
    f59314a884aae1ff: "預設",
    "1ed68d1bf9db2d7a": "沒有可選的推理強度",
  },
};

/** Words the host passes into the kit (placeholder, headings, a two-state option's states). */
export const PICKER_KIT_WORDS = {
  en: {
    searchModels: "Search models...",
    effort: "Effort",
    options: "Options",
    on: "On",
    off: "Off",
  },
  vi: {
    searchModels: "Tìm mô hình...",
    effort: "Mức suy luận",
    options: "Tùy chọn",
    on: "Bật",
    off: "Tắt",
  },
  "zh-Hant": {
    searchModels: "搜尋模型...",
    effort: "推理強度",
    options: "選項",
    on: "開啟",
    off: "關閉",
  },
} as const;
