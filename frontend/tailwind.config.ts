/**
 * Tailwind CSS 主题配置
 *
 * 设计约束（来自 design-taste-frontend 技能）：
 * - 一套颜色、一套圆角、一套字号，不做第二套
 * - 一个强调色（moss），其余靠墨色透明度分层
 * - 不用紫色/渐变/装饰性纹理
 */
import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          '"Noto Sans SC"',
          '"PingFang SC"',
          '"HarmonyOS Sans SC"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          "system-ui",
          "sans-serif",
        ],
        mono: [
          '"JetBrains Mono"',
          '"SF Mono"',
          '"Cascadia Code"',
          '"SFMono-Regular"',
          "Consolas",
          "monospace",
        ],
      },
      colors: {
        // 纸面（画布）与墨色构成主对比，moss 是唯一强调色
        parchment: "#f5f4f0",
        surface: "#ffffff",
        ink: "#17160f",
        soot: "#2f2d25",
        moss: "#186a4c",
        brass: "#8f6318",
        tomato: "#a83a2b",
        mist: "#e2dfd6",
      },
      borderRadius: {
        // 圆角刻度只保留四档，避免同一个界面出现五种弧度
        sm: "4px",
        DEFAULT: "8px",
        md: "10px",
        lg: "14px",
      },
      boxShadow: {
        line: "0 1px 0 rgba(23, 22, 15, 0.06)",
        soft: "0 1px 2px rgba(23, 22, 15, 0.04), 0 12px 28px -18px rgba(23, 22, 15, 0.28)",
        panel: "0 2px 4px rgba(23, 22, 15, 0.04), 0 24px 60px -24px rgba(23, 22, 15, 0.3)",
      },
      transitionTimingFunction: {
        out: "cubic-bezier(0.22, 0.61, 0.36, 1)",
      },
    },
  },
  plugins: [],
} satisfies Config;
