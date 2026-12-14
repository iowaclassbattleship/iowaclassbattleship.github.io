# Flying Nightmares — Macintosh edition in the browser.
#
#   make serve   -> http://localhost:8080/
#   make game    -> rebuild web/games/* from your own .cdr/.zip (needs machfs)
#   make clean   -> remove generated build files (keeps web/executor*)

PORT ?= 8080
DISC ?= ../Flying-Nightmares_Mac_EN.zip

serve:
	node server.mjs $(PORT)

game:
	python3 tools/prepare_mac_game.py "$(DISC)"

clean:
	rm -rf build

.PHONY: serve game clean
