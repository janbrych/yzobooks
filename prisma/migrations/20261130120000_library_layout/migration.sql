-- Where a library's books stand: its bookcases, shelves and floor plan, and
-- each catalogue title's shelf.
ALTER TABLE "Library" ADD COLUMN "layout" TEXT;
ALTER TABLE "LibraryBook" ADD COLUMN "shelfId" TEXT;
