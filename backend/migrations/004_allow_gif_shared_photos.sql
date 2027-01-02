ALTER TABLE shared_photos
  DROP CONSTRAINT shared_photos_photo_mime_check,
  ADD CONSTRAINT shared_photos_photo_mime_check CHECK (photo_mime IN ('image/jpeg', 'image/gif'));
