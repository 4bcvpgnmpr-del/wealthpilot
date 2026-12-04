import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WealthPilot — Planifica e invierte con criterio",
  description: "Planificación financiera personal e inversión orientativa.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <head>
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.49.0/dist/tabler-icons.min.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
