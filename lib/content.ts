import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { SiteContent } from './types';
import initialContent from '@/data/initial-content.json';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const CONTENT_FILE_PATH = path.join(process.cwd(), 'data', 'content.json');

// In-memory cache for ultra-fast response and serverless fallback
let memoryContentCache: SiteContent | null = null;

export interface DatabaseStatus {
  configured: boolean;
  hasServiceRoleKey: boolean;
  connected: boolean;
  tableExists: boolean;
  error?: string;
}

export async function getDatabaseStatus(): Promise<DatabaseStatus> {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return {
      configured: false,
      hasServiceRoleKey: false,
      connected: false,
      tableExists: false,
      error: 'Missing NEXT_PUBLIC_SUPABASE_URL or Supabase key.',
    };
  }

  const hasServiceRoleKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    const { error } = await supabase.from('site_content').select('id').limit(1);

    if (error) {
      return {
        configured: true,
        hasServiceRoleKey,
        connected: false,
        tableExists: error.code !== 'PGRST205',
        error: error.message,
      };
    }

    return {
      configured: true,
      hasServiceRoleKey,
      connected: true,
      tableExists: true,
    };
  } catch (err: any) {
    return {
      configured: true,
      hasServiceRoleKey,
      connected: false,
      tableExists: false,
      error: err?.message || 'Unable to reach Supabase.',
    };
  }
}

export async function getSiteContent(): Promise<SiteContent> {
  // 1. If Supabase is configured, attempt to load from Supabase
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
      const { data, error } = await supabase
        .from('site_content')
        .select('data')
        .eq('id', 'main')
        .single();

      if (!error && data?.data) {
        memoryContentCache = data.data as SiteContent;
        return memoryContentCache;
      }

      // If table exists but 'main' row is missing (PGRST116), seed it from local/initial content
      if (error?.code === 'PGRST116') {
        const seedContent = readLocalOrInitialContent();
        await supabase
          .from('site_content')
          .upsert({ id: 'main', data: seedContent, updated_at: new Date().toISOString() });
        memoryContentCache = seedContent;
        return seedContent;
      }
    } catch (err) {
      console.warn('Supabase content fetch failed, using local/cache fallback:', err);
    }
  }

  // 2. In-memory cache check (production optimization)
  if (process.env.NODE_ENV === 'production' && memoryContentCache) {
    return memoryContentCache;
  }

  // 3. Read from data/content.json on disk or bundled initial content
  const localContent = readLocalOrInitialContent();
  memoryContentCache = localContent;
  return localContent;
}

function readLocalOrInitialContent(): SiteContent {
  try {
    if (fs.existsSync(CONTENT_FILE_PATH)) {
      const raw = fs.readFileSync(CONTENT_FILE_PATH, 'utf-8');
      return JSON.parse(raw) as SiteContent;
    }
  } catch (fsErr) {
    console.warn('Could not read from data/content.json, using initial content:', fsErr);
  }

  return initialContent as unknown as SiteContent;
}

export async function updateSiteContent(
  updater: Partial<SiteContent> | ((current: SiteContent) => SiteContent)
): Promise<SiteContent> {
  const current = await getSiteContent();
  let updated: SiteContent;

  if (typeof updater === 'function') {
    updated = updater(current);
  } else {
    updated = {
      ...current,
      ...updater,
    };
  }

  let persistedToSupabase = false;
  let supabaseErrorMsg: string | null = null;

  // 1. If Supabase configured, save to Supabase
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
      const { error } = await supabase
        .from('site_content')
        .upsert({ id: 'main', data: updated, updated_at: new Date().toISOString() });
      if (error) {
        supabaseErrorMsg = error.message;
        console.error('Failed to save content to Supabase:', error);
      } else {
        persistedToSupabase = true;
      }
    } catch (sbErr: any) {
      supabaseErrorMsg = sbErr?.message || 'Supabase write exception';
      console.error('Supabase write exception:', sbErr);
    }
  } else {
    supabaseErrorMsg = 'Supabase is not configured.';
  }

  // 2. Write to local file data/content.json (works in local dev, read-only on Vercel)
  let persistedToFile = false;
  try {
    const dir = path.dirname(CONTENT_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(CONTENT_FILE_PATH, JSON.stringify(updated, null, 2), 'utf-8');
    persistedToFile = true;
  } catch (fsErr) {
    console.warn('Could not write to local content.json (normal in serverless envs):', fsErr);
  }

  // Fail loudly in production/serverless if Supabase persistence failed so changes aren't silently lost
  if (!persistedToSupabase && (!persistedToFile || process.env.VERCEL === '1')) {
    throw new Error(
      `Changes were NOT saved permanently: ${supabaseErrorMsg || 'Database write failed'}. ` +
      `Ensure the 'site_content' table exists in Supabase and SUPABASE_SERVICE_ROLE_KEY is set in Vercel.`
    );
  }

  // Only update in-memory cache after durable persistence succeeded
  memoryContentCache = updated;
  return updated;
}

