-- Restaurant shifts can follow the Admin's schedule (Settings → Shift times): each closing keeps
-- the name of the scheduled shift it belongs to (NULL when no shifts are set).
ALTER TABLE shift_closings ADD COLUMN shift_name TEXT;
