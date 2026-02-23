-- Enable necessary extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_cron";

-- Create posts table
CREATE TABLE IF NOT EXISTS public.posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    content TEXT NOT NULL,
    image_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    expires_at TIMESTAMP WITH TIME ZONE DEFAULT (NOW() + INTERVAL '30 days'),
    is_public BOOLEAN DEFAULT true,
    user_id UUID,
    ip_address TEXT
);

-- Create indexes for posts
CREATE INDEX IF NOT EXISTS idx_posts_expires_at ON public.posts(expires_at);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON public.posts(created_at);
CREATE INDEX IF NOT EXISTS idx_posts_user_id ON public.posts(user_id);

-- Create rate_limits table
CREATE TABLE IF NOT EXISTS public.rate_limits (
    ip TEXT PRIMARY KEY,
    requests_count INT DEFAULT 1,
    reset_at TIMESTAMP WITH TIME ZONE DEFAULT (NOW() + INTERVAL '1 minute')
);

-- Setup Storage Bucket for images
INSERT INTO storage.buckets (id, name, public) 
VALUES ('images', 'images', true)
ON CONFLICT (id) DO NOTHING;

-- Storage Policies
CREATE POLICY "Public Access" 
ON storage.objects FOR SELECT 
USING ( bucket_id = 'images' );

CREATE POLICY "Service Role Upload Access" 
ON storage.objects FOR INSERT 
WITH CHECK ( bucket_id = 'images' );

CREATE POLICY "Service Role Delete Access" 
ON storage.objects FOR DELETE 
USING ( bucket_id = 'images' );

-- Auto Cleanup Cron Job
SELECT cron.schedule(
    'cleanup-expired-posts',
    '0 * * * *', -- Run every hour
    $$
    DELETE FROM public.posts WHERE expires_at < NOW();
    -- Note: Storage files should ideally be deleted via edge function or triggers 
    -- but for simplicity, the database record is removed here.
    $$
);
