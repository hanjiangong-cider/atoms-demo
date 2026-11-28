import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Atoms Demo — 对话式 React 应用生成工作台",
  description:
    "基于 Next.js、Vercel AI SDK、Sandpack 与 Supabase 的中文 React 应用生成工作台。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="dark">
      <body className="min-h-screen overflow-hidden bg-[#090c12] text-[#edf2f7]">
        {children}
      </body>
    </html>
  );
}
