# OnTrack 0.6.0 store artwork

From this directory on macOS, run `swift render.swift`. Edit the titles and layout in that file.

- `store/` contains public, numbered PNGs by locale and device. Each locale includes five iPhone and five iPad screenshots.
- `review/supporter.png` is a separate Settings reference for the in-app purchase reviewer. The simulator displays a sample price. Verify the live product and price in App Store Connect.
- `source/` contains simulator captures from 2b20c31, using the Debug delay scenario, light appearance and electronic ticket filtering off. The trains, fares and times are sample data. Disable transfers for the direct view. For sharing, open Settings and customize the arrival message. English uses the editable template `Arrive at {{destination}} at {{arrivalTime}}`.
- `preview.png` is a contact sheet. Keep it, the source captures and the purchase reference out of public uploads.

For each refresh, check the rendered crops against the new UI, especially larger fonts, the bottom rows, localized times and currency. Check PNG dimensions and absence of alpha with `sips -g pixelWidth -g pixelHeight -g hasAlpha store/*/*/*.png`.

The workflow borrows capture and validation ideas from [AppShot](https://github.com/chrisvanbuskirk/appshot) and editable poster templates from [store-screenshots-skill](https://github.com/thearkxd/store-screenshots-skill). Neither is a build dependency. See [Apple screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/).

## Five-screen sequence

The screenshot order is automatic route selection, widgets, transfers, arrival sharing and live delay. The palette uses OnTrack blue (#357DE9), the web primary (#1858B8) and navy (#0F172A). The opening poster uses the complete transfer screen. The comparison shows the direct 12:04 arrival and the 11:56 connection. Match the example chat to the selected direct arrival on each device. For the delay panel, launch with `--mock-data`. Select train 102 on iPhone. The iPad uses the visible delay on the third row. Use the direct scenario for the iPad sharing panel.

The single widget shown per locale uses TrainWidgetContent adapted for macOS ImageRenderer with sample snapshots, the light palette and the share symbol in place of the interactive link. The surrounding wallpaper and example chat bubbles are illustrations. These are not captures from a user's Home Screen or conversation. The stored PNG inputs are sufficient to rebuild all posters.

To package only the public images, run `zip -FS -r ../../../build/OnTrack-0.6.0-store.zip store -i '*.png'` from here with the repository build directory present.
