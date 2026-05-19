import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Notion Calendar Feed",
  description: "Create subscribable iCal feeds from Notion databases."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
