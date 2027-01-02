ALTER TABLE shared_photos
  ADD COLUMN video_path TEXT,
  ADD COLUMN video_byte_size INT,
  ADD CONSTRAINT shared_photos_video_check CHECK (
    (video_path IS NULL AND video_byte_size IS NULL) OR (
      video_path IS NOT NULL AND video_path = btrim(video_path) AND char_length(video_path) > 0
      AND video_byte_size IS NOT NULL AND video_byte_size BETWEEN 1 AND 10485760
    )
  );
