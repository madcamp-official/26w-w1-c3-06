CREATE TABLE devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE games (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  line TEXT NOT NULL CHECK (line = btrim(line) AND char_length(line) BETWEEN 1 AND 200),
  emotions TEXT[] NOT NULL CHECK (
    array_ndims(emotions) = 1
    AND array_lower(emotions, 1) = 1
    AND cardinality(emotions) = 4
    AND emotions[1] IS NOT NULL AND emotions[1] = btrim(emotions[1]) AND char_length(emotions[1]) BETWEEN 1 AND 40
    AND emotions[2] IS NOT NULL AND emotions[2] = btrim(emotions[2]) AND char_length(emotions[2]) BETWEEN 1 AND 40
    AND emotions[3] IS NOT NULL AND emotions[3] = btrim(emotions[3]) AND char_length(emotions[3]) BETWEEN 1 AND 40
    AND emotions[4] IS NOT NULL AND emotions[4] = btrim(emotions[4]) AND char_length(emotions[4]) BETWEEN 1 AND 40
    AND emotions[1] <> emotions[2]
    AND emotions[1] <> emotions[3]
    AND emotions[1] <> emotions[4]
    AND emotions[2] <> emotions[3]
    AND emotions[2] <> emotions[4]
    AND emotions[3] <> emotions[4]
  ),
  player_count SMALLINT NOT NULL CHECK (player_count BETWEEN 3 AND 4),
  status TEXT NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'completed')),
  scorer TEXT NOT NULL CHECK (scorer IN ('mock', 'gemini')),
  consent_version TEXT NOT NULL CHECK (consent_version = btrim(consent_version) AND char_length(consent_version) BETWEEN 1 AND 32),
  consented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CHECK ((status = 'playing' AND completed_at IS NULL) OR (status = 'completed' AND completed_at IS NOT NULL))
);

CREATE TABLE players (
  id UUID PRIMARY KEY,
  game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 0 AND 3),
  name TEXT NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 16),
  total_score SMALLINT CHECK (total_score BETWEEN 0 AND 400),
  final_rank SMALLINT CHECK (final_rank BETWEEN 1 AND 4),
  CHECK ((total_score IS NULL) = (final_rank IS NULL)),
  UNIQUE (game_id, position)
);

CREATE TABLE performances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  round_no SMALLINT NOT NULL CHECK (round_no BETWEEN 1 AND 4),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scoring', 'scored', 'failed')),
  face_score SMALLINT CHECK (face_score BETWEEN 0 AND 50),
  voice_score SMALLINT CHECK (voice_score BETWEEN 0 AND 30),
  acting_score SMALLINT CHECK (acting_score BETWEEN 0 AND 20),
  score SMALLINT GENERATED ALWAYS AS (face_score + voice_score + acting_score) STORED,
  comment TEXT CHECK (comment IS NULL OR char_length(comment) <= 35),
  video_path TEXT,
  video_mime TEXT CHECK (video_mime IS NULL OR video_mime IN ('video/webm', 'video/mp4')),
  thumbnail_path TEXT,
  thumbnail_mime TEXT CHECK (thumbnail_mime IS NULL OR thumbnail_mime IN ('image/jpeg', 'image/webp')),
  model TEXT,
  prompt_version TEXT,
  scoring_duration_ms INT CHECK (scoring_duration_ms IS NULL OR scoring_duration_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at TIMESTAMPTZ,
  UNIQUE (player_id, round_no),
  CHECK ((video_path IS NULL) = (video_mime IS NULL)),
  CHECK ((thumbnail_path IS NULL) = (thumbnail_mime IS NULL)),
  CHECK (
    status <> 'scored'
    OR (
      face_score IS NOT NULL
      AND voice_score IS NOT NULL
      AND acting_score IS NOT NULL
      AND comment IS NOT NULL
      AND scored_at IS NOT NULL
    )
  ),
  CHECK (
    status = 'scored'
    OR (
      face_score IS NULL
      AND voice_score IS NULL
      AND acting_score IS NULL
      AND scored_at IS NULL
    )
  ),
  CHECK (status NOT IN ('pending', 'scoring') OR video_path IS NOT NULL)
);

CREATE TABLE daily_scoring_usage (
  usage_date DATE PRIMARY KEY,
  count INT NOT NULL DEFAULT 0 CHECK (count >= 0)
);

CREATE INDEX idx_games_device_created
  ON games (device_id, created_at DESC);

CREATE INDEX idx_games_completed_leaderboard
  ON games (completed_at ASC, id)
  WHERE status = 'completed';

CREATE INDEX idx_games_completed_public
  ON games (completed_at ASC, id)
  WHERE status = 'completed' AND scorer <> 'mock';

CREATE INDEX idx_players_leaderboard
  ON players (total_score DESC, game_id)
  WHERE total_score IS NOT NULL;

CREATE INDEX idx_performances_pending_recovery
  ON performances (created_at ASC)
  WHERE status IN ('pending', 'scoring');
