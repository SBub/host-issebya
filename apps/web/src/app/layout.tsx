import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AccountMenu } from "@/app/account-menu";

export const metadata: Metadata = {
  title: "host-issebya",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AccountMenu />
        {children}
      </body>
    </html>
  );
}
