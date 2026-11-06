-- Sign in with Google. Users created through Google have pw_hash = '' (password
-- login is impossible for them because verifyPassword rejects empty hashes).
ALTER TABLE users ADD COLUMN google_sub TEXT;
CREATE UNIQUE INDEX users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;
