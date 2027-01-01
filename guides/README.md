# Ask NeuralChroma

Try “How do I rotate an image?” or “How do I paint a gradient?” Ask also finds instructions for tools such as the Magic Wand. Ask searches the manual and walkthroughs offline. Choose **Show me** to follow a walkthrough. A manual answer shows the relevant passage directly.

Click **Ask** at the top or choose **Help → Ask NeuralChroma** on Mac. Type “My photo looks too yellow” or browse **Guides**. **Show me** points to the next control and waits if you need to open a picture, choose a layer or pick a tool. A newly opened picture starts a fresh conversation. Click **Ask about this** for a follow-up, **Why?** for more detail or **Done** to close. If the tip covers the part of the canvas you need, click **Move tip** to move it to the opposite corner.

Try “How do I make a black and white photo?” or “How can I hide the background?” Choose **Show me** to follow a walkthrough. To go straight to a particular step, click **Show** beside it on Mac or **Show step** with its number in the portable editor. **Stuck?** gives you a check to try. Choose **Ask about this** and type “That didn’t work” to ask about the same step. You decide which changes to make.

For white balance on Mac, choose the picture layer, find **White balance** in **Adjustments** and move it a little. Check an object you know should be gray. In the portable interface choose **Color & Effects → Color → Temp**, adjust **Temperature**, then preview and apply or cancel. Selecting a lesson can uncover a panel. You decide which edits to make.

The complete portable manual remains on F1. All 20 guided tasks use an offline book that matches this build. **Local AI** can ask LFM3-1.7B to highlight a useful step from the book. It can pick the wrong step, so the whole lesson stays visible. The shared model takes about 1.1 GB plus memory and power while running. Neural Hub manages the model, its terms and removal. Each editor has a separate switch. Only your question and matching instructions go to the local model. Keep private information out of questions.

## Contributing

The Mac-specific pages are in [mac-manual.md](mac-manual.md). Keep their instructions in sync with the app. Add example questions and the expected section IDs to `manual-questions.json`. Regenerate the published manual before syncing editor guides.

Edit `lessons.json`, `controls.json` and `questions.json`. Keep Mac and portable control names distinct where the interfaces differ. Add everyday phrases and a test question for each new task. Check the SwiftUI anchors, `Studio.helpFlags` and the React `useChromaGuide` adapter. A guide may reveal a panel. It must never run an image command.

From the matching Neural Hub checkout, run `python3 scripts/sync-guides.py /path/to/NeuralChroma --write`. Repeat without `--write` to verify the checked-in copies and both app versions. Include the generated books, Rust library, commands and web UI. The Mac edition links the matching SDK at build time. The portable edition can use the book without that SDK.

Run `node modernization/packaging/generate_manual_docs.mjs` from this repository for the reference manual. For an interactive check, build the portable frontend here and `hub-client` in Hub. With `playwright-core` available to Node and `CHROME` set to its executable, run `node scripts/check-chroma-guide.cjs /path/to/NeuralChroma` in Hub. Set `GUIDE_WEBKIT=1` for WebKit. The check uses the built editor’s showcase fixture with real guide queries and simulated project commands.
