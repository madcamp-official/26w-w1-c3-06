ALTER TABLE games
  DROP CONSTRAINT games_player_count_check,
  ADD CONSTRAINT games_player_count_check CHECK (player_count BETWEEN 2 AND 4);
