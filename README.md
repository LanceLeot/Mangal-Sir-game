# Mangal Sir's Christmas Hill Ride — V2

A single-player browser game prototype using HTML5 Canvas, JavaScript and Matter.js.

## Run locally
1. Open this folder in VS Code.
2. Install the **Live Server** extension by Ritwick Dey.
3. Right-click `index.html` and choose **Open with Live Server**.
4. Keep an internet connection active because Matter.js is loaded from cdnjs.

## Controls
- Right Arrow / D: accelerate
- Left Arrow / A / Space: brake
- Down Arrow / S: reverse
- V or the ride button: switch between Santa's sleigh and the red jeep
- R: restart
- Mobile: tap Ride to switch vehicles and hold the pedal-style BRAKE, REV and GAS controls
- Enter: start or retry the ride
- P or the pause button: pause or resume

## Publish on GitHub Pages
1. Create a public GitHub repository.
2. Upload all files and folders in this project. Keep both `assets/mangal-sir.webp` and `assets/mangal-sir-color.png` in the `assets` folder.
3. Open repository Settings → Pages.
4. Select Deploy from a branch, choose `main` and `/ (root)`, then Save.
5. Share the published GitHub Pages URL once deployment completes.

## V2 changes
- Fixed-step physics loop with a capped catch-up budget to avoid long frame stalls.
- Terrain collision bodies are generated ahead and removed behind the player, rather than simulating the whole course.
- Force-based acceleration, braking and reverse, with a smooth speed limit.
- Collision filters keep car parts from striking each other while preserving ground contact.
- Damped spring suspension and independent keyboard/touch hold tracking.
- Canvas-drawn Santa sleigh and animated reindeer ride, with the jeep kept as a switchable ride.
- Input is cleared when the browser window loses focus.
- HUD updates are throttled to reduce unnecessary DOM work.
- Pickups continue spawning during long rides, and snow stays visible as the camera advances.
- Matter.js falls back to a second CDN if the primary host is unavailable.
- Keyboard focus is visible, and game messages are announced to assistive technology.
- The sleigh runners and reindeer feet follow the local snowline while grounded.
- Santa sits behind the sleigh rim with bent arms holding the reins, instead of a floating portrait.
- The scene now has a festive title plaque, portrait and collectible panels, and a moonlit village with snowy lit pines.
- Analog speed and fuel dials replace the fuel bar, with metal pedal controls for brake and gas.
- The jeep ride now has a larger red 4x4 body, treaded wheels, holiday lights, gifts and Mangal Sir in the driver seat.
- The colorized Mangal Sir portrait is used in the HUD and both rides, with his upper body and hands positioned at the sleigh reins or jeep steering wheel.

## Testing note
No automated test runner is included. Check JavaScript syntax with `node --check game.js`. Matter.js is fetched from a CDN at runtime, so opening the game requires an internet connection.
