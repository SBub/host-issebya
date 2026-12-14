import Link from "next/link";

export default function HomePage() {
  return (
    <main>
      <p>host-issebya: guest communication for hosts.</p>
      <ul>
        <li>
          <Link href="/login">Log in</Link>
        </li>
        <li>
          <Link href="/dashboard">Dashboard</Link>
        </li>
        <li>
          <Link href="/host/start">List your property</Link>
        </li>
      </ul>
    </main>
  );
}
