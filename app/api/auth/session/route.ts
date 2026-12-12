import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { getStorageStatus } from '@/lib/storage';
import { getDatabaseStatus } from '@/lib/content';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const authenticated = isAuthenticated();
    const storage = authenticated ? getStorageStatus() : null;
    const database = authenticated ? await getDatabaseStatus() : null;

    return NextResponse.json({
      authenticated,
      storage,
      database,
      user: authenticated ? (process.env.ADMIN_USERNAME || 'administrator') : null,
    });
  } catch {
    return NextResponse.json({ authenticated: false, storage: null, database: null, user: null }, { status: 500 });
  }
}
