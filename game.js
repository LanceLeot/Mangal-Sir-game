(() => {
  "use strict";

  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;

  const ui = {
    gifts: document.getElementById("gifts"),
    coins: document.getElementById("coins"),
    fuel: document.getElementById("fuel"),
    speed: document.getElementById("speed"),
    distance: document.getElementById("distance"),
    rideMode: document.getElementById("ride-mode"),
    message: document.getElementById("message"),
    messageTitle: document.getElementById("message-title"),
    messageText: document.getElementById("message-text"),
    start: document.getElementById("start"),
    pause: document.getElementById("pause")
  };

  if (!window.Matter) {
    ui.messageTitle.textContent = "Physics engine did not load";
    ui.messageText.textContent = "Please check your internet connection and refresh the page.";
    throw new Error("Matter.js failed to load. Check the CDN connection.");
  }

  const { Engine, Bodies, Body, Composite, Constraint } = Matter;
  const face = new Image();
  face.src = "assets/mangal-sir-color.png";

  const keys = { gas: false, brake: false, reverse: false };
  const pressedKeys = new Set();
  const activePointers = { gas: new Set(), brake: new Set(), reverse: new Set() };
  const FIXED_STEP = 1000 / 60;
  const FIXED_STEP_SQUARED = FIXED_STEP * FIXED_STEP;
  const TERRAIN_STEP = 70;
  const TERRAIN_WIDTH = 900;
  const PICKUP_SPACING = 280;
  const PICKUP_LOOKAHEAD = 1200;
  const MAX_FRAME_DELTA = 50;
  const GROUND_CATEGORY = 0x0001;
  const VEHICLE_CATEGORY = 0x0002;

  let engine, car, terrainBodies, terrainStart, terrainEnd;
  let pickups, pickupEnd, cameraX, gifts, coins, fuel, started, paused, gameOver, startX;
  let rideMode = "sleigh";
  let accumulator = 0;
  let previousFrame = 0;
  let lastHudUpdate = 0;

  // Smooth, repeatable rolling hills. Coordinates are in world pixels.
  function groundY(x) {
    return 405
      + Math.sin(x * 0.0032) * 48
      + Math.sin(x * 0.0075) * 17
      + Math.sin(x * 0.00115) * 28;
  }

  function terrainBodyForSegment(x1) {
    const x2 = x1 + TERRAIN_STEP;
    const y1 = groundY(x1);
    const y2 = groundY(x2);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const body = Bodies.rectangle(
      (x1 + x2) / 2,
      (y1 + y2) / 2 + 28,
      length + 2,
      58,
      {
        isStatic: true,
        angle,
        friction: 0.95,
        frictionStatic: 1.2,
        collisionFilter: { category: GROUND_CATEGORY, mask: VEHICLE_CATEGORY },
        label: "ground"
      }
    );
    body.plugin.segmentX = x1;
    return body;
  }

  function addTerrainAhead(playerX) {
    const wantedEnd = Math.ceil((playerX + TERRAIN_WIDTH) / TERRAIN_STEP) * TERRAIN_STEP;
    while (terrainEnd < wantedEnd) {
      const body = terrainBodyForSegment(terrainEnd);
      terrainBodies.push(body);
      Composite.add(engine.world, body);
      terrainEnd += TERRAIN_STEP;
    }

    const wantedStart = Math.floor((playerX - 260) / TERRAIN_STEP) * TERRAIN_STEP;
    while (terrainStart < wantedStart && terrainBodies.length > 10) {
      const oldBody = terrainBodies.shift();
      Composite.remove(engine.world, oldBody);
      terrainStart += TERRAIN_STEP;
    }
  }

  function buildInitialTerrain(playerX) {
    terrainBodies = [];
    terrainStart = Math.floor((playerX - 350) / TERRAIN_STEP) * TERRAIN_STEP;
    terrainEnd = terrainStart;
    addTerrainAhead(playerX);
  }

  function addPickupsAhead(playerX) {
    const wantedEnd = playerX + PICKUP_LOOKAHEAD;
    while (pickupEnd <= wantedEnd) {
      const x = pickupEnd;
      const y = groundY(x) - 72 - (Math.sin(x * 0.019) + 1) * 13;
      pickups.push({
        x,
        y,
        type: (Math.floor(x / PICKUP_SPACING) % 5 === 0) ? "gift" : "coin",
        taken: false
      });
      pickupEnd += PICKUP_SPACING;
    }

    pickups = pickups.filter(item => !item.taken && item.x >= playerX - 160);
  }

  function makePickups(playerX) {
    pickups = [];
    pickupEnd = 480;
    addPickupsAhead(playerX);
  }

  function createCar(x) {
    // Start wheels close to the ground so the vehicle settles gently.
    const surface = groundY(x);
    const chassis = Bodies.rectangle(x, surface - 78, 118, 32, {
      density: 0.0032,
      friction: 0.75,
      frictionAir: 0.03,
      restitution: 0,
      collisionFilter: { category: VEHICLE_CATEGORY, mask: GROUND_CATEGORY },
      chamfer: { radius: 9 },
      label: "car"
    });

    const wheelOptions = {
      density: 0.0024,
      friction: 1.1,
      frictionStatic: 1.5,
      frictionAir: 0.012,
      restitution: 0,
      collisionFilter: { category: VEHICLE_CATEGORY, mask: GROUND_CATEGORY },
      label: "wheel"
    };
    const frontWheel = Bodies.circle(x + 39, surface - 29, 25, wheelOptions);
    const rearWheel = Bodies.circle(x - 39, surface - 29, 25, wheelOptions);

    // Spring constraints provide suspension travel. Vehicle collision filters keep
    // the wheels from hitting the chassis while still letting both grip the ground.
    const frontSpring = Constraint.create({
      bodyA: chassis,
      pointA: { x: 39, y: 16 },
      bodyB: frontWheel,
      pointB: { x: 0, y: 0 },
      length: 33,
      stiffness: 0.22,
      damping: 0.24,
      collideConnected: false
    });
    const rearSpring = Constraint.create({
      bodyA: chassis,
      pointA: { x: -39, y: 16 },
      bodyB: rearWheel,
      pointB: { x: 0, y: 0 },
      length: 33,
      stiffness: 0.22,
      damping: 0.24,
      collideConnected: false
    });

    Composite.add(engine.world, [chassis, frontWheel, rearWheel, frontSpring, rearSpring]);
    return {
      chassis,
      wheels: [rearWheel, frontWheel],
      springs: [rearSpring, frontSpring],
      groundedWheels: new Set()
    };
  }

  function reset() {
    if (engine) {
      Engine.clear(engine);
      Composite.clear(engine.world, false);
    }

    engine = Engine.create({
      // Keep the player vehicle awake so input always takes effect.
      enableSleeping: false,
      positionIterations: 6,
      velocityIterations: 5,
      constraintIterations: 3
    });
    engine.gravity.y = 1;
    engine.gravity.scale = 0.001;

    const spawnX = 150;
    buildInitialTerrain(spawnX);
    car = createCar(spawnX);
    makePickups(spawnX);

    cameraX = 0;
    gifts = 0;
    coins = 0;
    fuel = 100;
    started = false;
    paused = false;
    gameOver = false;
    startX = spawnX;
    accumulator = 0;
    previousFrame = 0;
    clearInputs();

    ui.message.classList.remove("hidden");
    ui.messageTitle.textContent = "Ready, Mangal Sir?";
    ui.messageText.textContent = "Hold → or D to accelerate. ← / A brakes; ↓ / S reverses. Press V or Ride to switch vehicles.";
    ui.start.textContent = "Start the ride";
    updateRideModeButton();
    updatePauseButton();
    updateHud(true);
  }

  function updateRideModeButton() {
    const inSleigh = rideMode === "sleigh";
    ui.rideMode.textContent = inSleigh ? "Ride: Sleigh" : "Ride: Jeep";
    ui.rideMode.setAttribute("aria-pressed", String(inSleigh));
  }

  function toggleRideMode() {
    rideMode = rideMode === "sleigh" ? "jeep" : "sleigh";
    updateRideModeButton();
  }

  function updatePauseButton() {
    if (!ui.pause) return;
    ui.pause.textContent = paused ? "▶" : "Ⅱ";
    ui.pause.setAttribute("aria-label", paused ? "Resume ride" : "Pause ride");
    ui.pause.setAttribute("aria-pressed", String(paused));
  }

  function updateHud(force = false) {
    const now = performance.now();
    if (!force && now - lastHudUpdate < 100) return;
    lastHudUpdate = now;
    ui.gifts.textContent = String(gifts);
    ui.coins.textContent = String(coins);
    ui.fuel.textContent = `${Math.max(0, Math.ceil(fuel))}%`;
    ui.speed.textContent = `${Math.min(160, Math.round(Math.abs(car.chassis.velocity.x) * 21.6))} km/h`;
    ui.distance.textContent = `${Math.max(0, Math.floor((car.chassis.position.x - startX) / 10))} m`;
  }

  function startGame() {
    if (gameOver) reset();
    paused = false;
    started = true;
    ui.message.classList.add("hidden");
    updatePauseButton();
  }

  function togglePause() {
    if (gameOver || !started) return;
    paused = !paused;
    if (paused) {
      clearInputs();
      ui.messageTitle.textContent = "Ride paused";
      ui.messageText.textContent = "Take a breather. Resume when you are ready.";
      ui.start.textContent = "Resume the ride";
      ui.message.classList.remove("hidden");
    } else {
      ui.message.classList.add("hidden");
    }
    updatePauseButton();
  }

  function endGame(reason) {
    if (gameOver) return;
    gameOver = true;
    started = false;
    paused = false;
    clearInputs();
    updatePauseButton();
    const distance = Math.max(0, Math.floor((car.chassis.position.x - startX) / 10));
    ui.messageTitle.textContent = reason === "fuel" ? "Out of fuel! ⛽" : "Ride over! 🎅";
    ui.messageText.textContent = `Mangal Sir travelled ${distance} m and collected ${coins} coins and ${gifts} gifts.`;
    ui.start.textContent = "Try again";
    ui.message.classList.remove("hidden");
  }

  function applyDrivingControls() {
    const chassis = car.chassis;
    const maxForwardSpeed = 7.5;
    const maxReverseSpeed = 2.4;
    const brakeDeceleration = 0.32;
    const forwardAcceleration = 0.13;
    const reverseAcceleration = 0.075;
    const vx = chassis.velocity.x;

    // Drive force goes through tires that are actually touching the ground.
    // In the air, an equal and opposite force pair spins the rear wheel without
    // giving the whole vehicle an unrealistic horizontal push.
    const applyWheelMotor = accelerationPerStep => {
      const vehicleMass = chassis.mass + car.wheels.reduce((sum, wheel) => sum + wheel.mass, 0);
      const forceX = vehicleMass * accelerationPerStep / FIXED_STEP_SQUARED;
      const contactWheels = car.wheels.filter(wheel => car.groundedWheels.has(wheel));

      if (contactWheels.length > 0) {
        for (const wheel of contactWheels) {
          Body.applyForce(wheel, {
            x: wheel.position.x,
            y: wheel.position.y - wheel.circleRadius * 0.72
          }, { x: forceX / contactWheels.length, y: 0 });
        }
        return;
      }

      const wheel = car.wheels[0];
      const arm = wheel.circleRadius * 0.72;
      const couple = forceX * 0.5;
      Body.applyForce(wheel, { x: wheel.position.x, y: wheel.position.y - arm }, { x: couple, y: 0 });
      Body.applyForce(wheel, { x: wheel.position.x, y: wheel.position.y + arm }, { x: -couple, y: 0 });
    };

    const applyAirPitch = direction => {
      const arm = 42;
      const forceY = chassis.inertia * 0.0016 / (2 * arm * FIXED_STEP_SQUARED);
      Body.applyForce(chassis, {
        x: chassis.position.x + arm,
        y: chassis.position.y
      }, { x: 0, y: direction * forceY });
      Body.applyForce(chassis, {
        x: chassis.position.x - arm,
        y: chassis.position.y
      }, { x: 0, y: -direction * forceY });
    };

    if (keys.brake) {
      if (Math.abs(vx) > 0.025) {
        applyWheelMotor(-Math.sign(vx) * Math.min(brakeDeceleration, Math.abs(vx)));
      } else if (car.groundedWheels.size > 0) {
        // Hold the jeep against downhill gravity when it has nearly stopped.
        const x = chassis.position.x;
        const slope = (groundY(x + 20) - groundY(x - 20)) / 40;
        const gravityAlongSlope = engine.gravity.y * engine.gravity.scale
          * FIXED_STEP_SQUARED * slope / Math.hypot(1, slope);
        applyWheelMotor(-gravityAlongSlope);
      }
    } else if (keys.reverse) {
      if (vx > 0.025) {
        applyWheelMotor(-Math.min(brakeDeceleration, vx));
      } else if (vx > -maxReverseSpeed) {
        applyWheelMotor(-Math.min(reverseAcceleration, -maxReverseSpeed - vx));
      }
    } else if (keys.gas && fuel > 0) {
      if (vx < -0.025) {
        applyWheelMotor(Math.min(brakeDeceleration, -vx));
      } else if (vx < maxForwardSpeed) {
        applyWheelMotor(Math.min(forwardAcceleration, maxForwardSpeed - vx));
      }
      fuel = Math.max(0, fuel - 0.003);
    }

    // Braking and throttle also control the pitch while both tires are airborne.
    if (car.groundedWheels.size === 0) {
      if (keys.brake || keys.reverse) applyAirPitch(1);
      else if (keys.gas) applyAirPitch(-1);
    }

    // Gravity can push the vehicle past its speed limits on a descent. Only
    // tires in contact can apply this counter-force.
    if (car.groundedWheels.size > 0 && vx > maxForwardSpeed) {
      applyWheelMotor(-Math.min(0.42, (vx - maxForwardSpeed) * 0.28));
    } else if (car.groundedWheels.size > 0 && vx < -maxReverseSpeed) {
      applyWheelMotor(Math.min(0.28, (-maxReverseSpeed - vx) * 0.3));
    }

    // This is a safety limit for a rare solver impulse, not the drive control.
    if (Math.abs(chassis.angularVelocity) > 0.18) {
      Body.setAngularVelocity(chassis, Math.sign(chassis.angularVelocity) * 0.18);
    }
  }

  function refreshInputs() {
    if (paused) {
      keys.gas = false;
      keys.brake = false;
      keys.reverse = false;
      return;
    }
    const hasKey = (...names) => names.some(name => pressedKeys.has(name));
    keys.gas = hasKey("arrowright", "d") || activePointers.gas.size > 0;
    keys.brake = hasKey("arrowleft", "a", " ") || activePointers.brake.size > 0;
    keys.reverse = hasKey("arrowdown", "s") || activePointers.reverse.size > 0;
  }

  function clearInputs() {
    pressedKeys.clear();
    for (const pointers of Object.values(activePointers)) pointers.clear();
    refreshInputs();
  }

  function releasePointer(pointerId) {
    for (const pointers of Object.values(activePointers)) pointers.delete(pointerId);
    refreshInputs();
  }

  function collectPickups() {
    const p = car.chassis.position;
    for (const item of pickups) {
      if (item.taken || item.x < p.x - 100 || item.x > p.x + 100) continue;
      if (Math.hypot(item.x - p.x, item.y - p.y) < 76) {
        item.taken = true;
        if (item.type === "gift") gifts += 1;
        else coins += 10;
      }
    }
  }

  function updateGroundContacts() {
    const touchingWheels = new Set();
    for (const pair of engine.pairs.list) {
      if (!pair.isActive) continue;
      const { bodyA, bodyB } = pair;
      if (bodyA.label === "wheel" && bodyB.label === "ground") touchingWheels.add(bodyA);
      else if (bodyB.label === "wheel" && bodyA.label === "ground") touchingWheels.add(bodyB);
    }
    car.groundedWheels = touchingWheels;
  }

  function fixedUpdate() {
    if (!started || gameOver) return;

    applyDrivingControls();
    Engine.update(engine, FIXED_STEP);
    updateGroundContacts();

    const p = car.chassis.position;
    addTerrainAhead(p.x);
    addPickupsAhead(p.x);
    const cameraTarget = Math.max(0, p.x - 310);
    cameraX += (cameraTarget - cameraX) * 0.14;
    collectPickups();

    if (p.y > H + 300) {
      endGame("crash");
    } else if (fuel <= 0) {
      endGame("fuel");
    } else if (Math.abs(car.chassis.angle) > 2.25) {
      endGame("crash");
    }
    updateHud();
  }

  function roundedRect(x, y, w, h, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }

  function drawBackground() {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#063b78");
    sky.addColorStop(0.48, "#176da9");
    sky.addColorStop(0.72, "#72bce2");
    sky.addColorStop(1, "#e4f7ff");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Soft moonlight halo adds depth behind the village.
    const moonGlow = ctx.createRadialGradient(790, 105, 10, 790, 105, 115);
    moonGlow.addColorStop(0, "#fff6c966");
    moonGlow.addColorStop(1, "#fff6c900");
    ctx.fillStyle = moonGlow;
    ctx.fillRect(660, 0, 260, 230);
    ctx.fillStyle = "#fff4c9";
    ctx.shadowColor = "#fff4c9";
    ctx.shadowBlur = 24;
    ctx.beginPath();
    ctx.arc(790, 105, 48, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Santa and the sleigh cross the moon as a small storybook silhouette.
    ctx.save();
    ctx.translate(790, 105);
    ctx.scale(0.52, 0.52);
    ctx.fillStyle = "#31577e";
    ctx.strokeStyle = "#31577e";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(-8, 11, 18, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-28, 18);
    ctx.lineTo(10, 18);
    ctx.quadraticCurveTo(20, 18, 22, 7);
    ctx.lineTo(17, 22);
    ctx.quadraticCurveTo(13, 27, 4, 27);
    ctx.lineTo(-23, 27);
    ctx.stroke();
    for (const dx of [25, 43, 61]) {
      ctx.beginPath();
      ctx.ellipse(dx, 9, 11, 5, -0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(dx + 5, 5);
      ctx.lineTo(dx + 8, -4);
      ctx.lineTo(dx + 13, -1);
      ctx.moveTo(dx + 6, 4);
      ctx.lineTo(dx + 3, -4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(dx - 5, 12);
      ctx.lineTo(dx - 7, 20);
      ctx.moveTo(dx + 3, 12);
      ctx.lineTo(dx + 1, 20);
      ctx.stroke();
    }
    ctx.restore();

    // A few soft cloud bands give the sky some movement and depth.
    ctx.fillStyle = "#e9f8ff70";
    for (let i = 0; i < 4; i++) {
      const x = (i * 280 - cameraX * 0.08 + 1440) % 1440 - 120;
      const y = 155 + (i % 2) * 34;
      ctx.beginPath();
      ctx.ellipse(x, y, 70, 13, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 44, y - 7, 38, 15, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 78, y + 2, 47, 11, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Distant mountain layers scroll slowly behind the track.
    ctx.fillStyle = "#6ca6c8";
    for (let i = -1; i < 8; i++) {
      const x = i * 210 - ((cameraX * 0.12) % 210);
      ctx.beginPath();
      ctx.moveTo(x, 388);
      ctx.lineTo(x + 100, 172 + (i % 2) * 33);
      ctx.lineTo(x + 210, 388);
      ctx.fill();
      ctx.fillStyle = "#d7f0fb";
      ctx.beginPath();
      ctx.moveTo(x + 68, 240 + (i % 2) * 33);
      ctx.lineTo(x + 100, 172 + (i % 2) * 33);
      ctx.lineTo(x + 133, 242 + (i % 2) * 33);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#6ca6c8";
    }

    // Snowy pines drift more quickly than the distant peaks.
    for (let i = -1; i < 13; i++) {
      const x = i * 130 - ((cameraX * 0.31) % 130);
      drawPine(x, 397 + (i % 3) * 8, 0.7 + (i % 2) * 0.13, i);
    }

    // Deterministic falling snow; no timers or extra animation loops.
    ctx.fillStyle = "#ffffffaa";
    const snowOffset = (performance.now() * 0.025) % 360;
    const trackWidth = W + 20;
    for (let i = 0; i < 55; i++) {
      const rawX = i * 173 - cameraX * 0.55 + W * 2;
      const x = ((rawX % trackWidth) + trackWidth) % trackWidth;
      const y = (i * 71 + 35 + snowOffset) % 340;
      ctx.beginPath();
      ctx.arc(x, y, i % 3 === 0 ? 3 : 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawPine(x, baseY, scale, seed = 0) {
    ctx.save();
    ctx.translate(x, baseY);
    ctx.scale(scale, scale);
    ctx.fillStyle = "#67442e";
    ctx.fillRect(-5, -19, 10, 20);
    const tiers = [
      { top: -125, base: -61, width: 48 },
      { top: -92, base: -32, width: 39 },
      { top: -60, base: -8, width: 29 }
    ];
    tiers.forEach((tier, index) => {
      ctx.fillStyle = index % 2 ? "#17634f" : "#0e594b";
      ctx.beginPath();
      ctx.moveTo(0, tier.top);
      ctx.lineTo(-tier.width, tier.base);
      ctx.lineTo(tier.width, tier.base);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#f5fcff";
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, tier.top + 7);
      ctx.lineTo(-tier.width * 0.72, tier.base - 2);
      ctx.moveTo(0, tier.top + 7);
      ctx.lineTo(tier.width * 0.72, tier.base - 2);
      ctx.stroke();
    });
    const bulbs = [[-16, -48], [17, -69], [-8, -92], [7, -23]];
    for (let i = 0; i < bulbs.length; i++) {
      ctx.fillStyle = ["#ffd45e", "#f14b4a", "#a7f0ff"][((i + seed) % 3 + 3) % 3];
      ctx.beginPath();
      ctx.arc(bulbs[i][0], bulbs[i][1], 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawHouse(x, baseY, scale, seed = 0) {
    ctx.save();
    ctx.translate(x, baseY);
    ctx.scale(scale, scale);
    const wallColor = seed % 2 ? "#e7f5ff" : "#f6fbff";
    const roofColor = seed % 2 ? "#8d3d38" : "#315875";
    ctx.fillStyle = wallColor;
    ctx.fillRect(-39, -66, 78, 66);
    ctx.fillStyle = roofColor;
    ctx.beginPath();
    ctx.moveTo(-49, -64);
    ctx.lineTo(0, -105);
    ctx.lineTo(49, -64);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-47, -65);
    ctx.lineTo(0, -103);
    ctx.lineTo(47, -65);
    ctx.stroke();
    ctx.fillStyle = "#ffd575";
    ctx.fillRect(-27, -43, 13, 17);
    ctx.fillRect(14, -43, 13, 17);
    ctx.fillStyle = "#875039";
    ctx.fillRect(-7, -32, 16, 32);
    ctx.fillStyle = "#fff";
    ctx.fillRect(-42, -5, 84, 5);
    ctx.restore();
  }

  function drawDial(cx, cy, radius, label, display, unit, ratio, accent) {
    const startAngle = Math.PI * 0.75;
    const endAngle = Math.PI * 2.25;
    const valueAngle = startAngle + (endAngle - startAngle) * Math.max(0, Math.min(1, ratio));
    ctx.save();
    ctx.shadowColor = "#061523aa";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    const metal = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    metal.addColorStop(0, "#f5fbff");
    metal.addColorStop(0.48, "#73889d");
    metal.addColorStop(1, "#eaf5ff");
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    const faceGradient = ctx.createRadialGradient(cx - 12, cy - 16, 4, cx, cy, radius - 5);
    faceGradient.addColorStop(0, "#293a4b");
    faceGradient.addColorStop(1, "#101820");
    ctx.fillStyle = faceGradient;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#d8e6f0";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 12, startAngle, endAngle);
    ctx.strokeStyle = "#718092";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 12, startAngle, valueAngle);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 5;
    ctx.stroke();

    for (let i = 0; i <= 10; i++) {
      const angle = startAngle + (endAngle - startAngle) * i / 10;
      const outer = radius - 14;
      const inner = i % 2 === 0 ? radius - 23 : radius - 19;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
      ctx.lineTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
      ctx.strokeStyle = i <= ratio * 10 ? accent : "#e8f1f8";
      ctx.lineWidth = i % 2 === 0 ? 2.4 : 1.4;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(valueAngle) * (radius - 24), cy + Math.sin(valueAngle) * (radius - 24));
    ctx.strokeStyle = "#ff4e4e";
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.fillStyle = "#ff554d";
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#661f26";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    ctx.font = "1000 14px system-ui";
    ctx.fillText(display, cx, cy + 17);
    if (unit) {
      ctx.fillStyle = "#b8c9d7";
      ctx.font = "800 8px system-ui";
      ctx.fillText(unit, cx, cy + 28);
    }
    ctx.fillStyle = "#f4f8fc";
    ctx.font = "1000 9px system-ui";
    ctx.fillText(label, cx, cy + radius - 12);
    ctx.restore();
  }

  function drawGameHud() {
    ctx.save();

    // Portrait and collectible counters.
    roundedRect(16, 14, 84, 88, 14, "#0b2c4beF");
    ctx.strokeStyle = "#f7d982";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(17.5, 15.5, 81, 85, 13);
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(23, 20, 70, 76, 10);
    ctx.clip();
    if (face.complete && face.naturalWidth > 0) {
      ctx.drawImage(face, 23, 20, 70, 76);
    } else {
      const portrait = ctx.createLinearGradient(23, 20, 23, 96);
      portrait.addColorStop(0, "#73bfe9");
      portrait.addColorStop(1, "#fff0ce");
      ctx.fillStyle = portrait;
      ctx.fillRect(23, 20, 70, 76);
      ctx.fillStyle = "#d88d68";
      ctx.beginPath();
      ctx.arc(58, 55, 20, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    roundedRect(110, 14, 190, 88, 13, "#102f4deF");
    ctx.fillStyle = "#ffcf32";
    ctx.beginPath();
    ctx.arc(130, 42, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#9a5b0c";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "1000 18px system-ui";
    ctx.textAlign = "left";
    ctx.fillText(coins.toLocaleString(), 151, 48);
    ctx.fillStyle = "#b8e4f5";
    ctx.font = "900 9px system-ui";
    ctx.fillText("COINS", 151, 59);
    ctx.strokeStyle = "#ffffff35";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(122, 66);
    ctx.lineTo(287, 66);
    ctx.stroke();
    roundedRect(122, 76, 17, 17, 3, "#d42c39");
    ctx.fillStyle = "#ffd34e";
    ctx.fillRect(128, 76, 5, 17);
    ctx.fillRect(122, 82, 17, 5);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "left";
    ctx.font = "1000 15px system-ui";
    ctx.fillText(String(gifts), 151, 90);
    ctx.fillStyle = "#b8e4f5";
    ctx.font = "900 9px system-ui";
    ctx.fillText("GIFTS", 177, 90);

    // Wooden title plaque, styled like a festive game logo.
    const plaque = ctx.createLinearGradient(0, 13, 0, 103);
    plaque.addColorStop(0, "#9d663c");
    plaque.addColorStop(0.5, "#754529");
    plaque.addColorStop(1, "#4d2c20");
    roundedRect(315, 13, 350, 90, 19, plaque);
    ctx.strokeStyle = "#f5cf68";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(317, 15, 346, 86, 17);
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.font = "italic 900 16px system-ui";
    ctx.fillStyle = "#fff3dc";
    ctx.fillText("MANGAL SIR'S", 490, 36);
    ctx.font = "italic 1000 27px system-ui";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#76222a";
    ctx.strokeText("CHRISTMAS", 490, 65);
    ctx.fillStyle = "#fff8e8";
    ctx.fillText("CHRISTMAS", 490, 65);
    ctx.font = "italic 1000 17px system-ui";
    ctx.fillStyle = "#ffdb59";
    ctx.fillText("HILL RIDE", 490, 88);
    for (const berryX of [333, 646]) {
      ctx.fillStyle = "#1c8051";
      ctx.beginPath();
      ctx.ellipse(berryX, 83, 12, 5, berryX < 400 ? -0.4 : 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e43b40";
      ctx.beginPath();
      ctx.arc(berryX + (berryX < 400 ? 8 : -8), 88, 4, 0, Math.PI * 2);
      ctx.arc(berryX + (berryX < 400 ? 14 : -14), 82, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Distance and a looping progress bar toward the next village flag.
    roundedRect(744, 15, 154, 87, 14, "#0b2c4beF");
    ctx.strokeStyle = "#7dc9ee";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(745, 16, 152, 85, 13);
    ctx.stroke();
    ctx.fillStyle = "#ffc8b5";
    ctx.fillRect(760, 28, 3, 25);
    ctx.fillStyle = "#ef3f42";
    ctx.beginPath();
    ctx.moveTo(763, 29);
    ctx.lineTo(780, 34);
    ctx.lineTo(763, 40);
    ctx.closePath();
    ctx.fill();
    const distance = Math.max(0, Math.floor((car.chassis.position.x - startX) / 10));
    ctx.textAlign = "right";
    ctx.fillStyle = "#fff";
    ctx.font = "1000 21px system-ui";
    ctx.fillText(`${distance} m`, 884, 47);
    ctx.textAlign = "left";
    ctx.fillStyle = "#b8e4f5";
    ctx.font = "800 9px system-ui";
    ctx.fillText("NEXT FLAG", 762, 67);
    roundedRect(762, 76, 116, 8, 4, "#071827");
    const progress = (distance % 1000) / 1000;
    const progressGradient = ctx.createLinearGradient(762, 0, 878, 0);
    progressGradient.addColorStop(0, "#43e46d");
    progressGradient.addColorStop(1, "#ffd45a");
    roundedRect(763, 77, 114 * progress, 6, 3, progressGradient);

    const speed = Math.min(160, Math.round(Math.abs(car.chassis.velocity.x) * 21.6));
    drawDial(374, 472, 52, "SPEED", String(speed), "km/h", speed / 160, "#e84a4b");
    const fuelColor = fuel < 20 ? "#ef4b4b" : "#5ad772";
    drawDial(586, 472, 52, "FUEL", `${Math.max(0, Math.ceil(fuel))}%`, "", fuel / 100, fuelColor);
    ctx.restore();
  }

  function drawTerrain() {
    ctx.beginPath();
    ctx.moveTo(-10, H);
    for (let sx = -20; sx <= W + 20; sx += 6) {
      ctx.lineTo(sx, groundY(sx + cameraX));
    }
    ctx.lineTo(W + 10, H);
    ctx.closePath();

    const dirt = ctx.createLinearGradient(0, 380, 0, H);
    dirt.addColorStop(0, "#9a592d");
    dirt.addColorStop(1, "#4d281c");
    ctx.fillStyle = dirt;
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-10, H);
    for (let sx = -20; sx <= W + 20; sx += 6) {
      ctx.lineTo(sx, groundY(sx + cameraX));
    }
    ctx.lineTo(W + 10, H);
    ctx.closePath();
    ctx.clip();
    for (let row = 0; row < 9; row++) {
      const y = 420 + row * 17;
      ctx.strokeStyle = row % 2 ? "#d8874a24" : "#25160f24";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-20, y + Math.sin(cameraX * 0.002 + row) * 4);
      for (let sx = 0; sx <= W + 20; sx += 24) {
        ctx.lineTo(sx, y + Math.sin((sx + cameraX) * 0.012 + row) * 5);
      }
      ctx.stroke();
    }
    ctx.restore();

    ctx.beginPath();
    for (let sx = -20; sx <= W + 20; sx += 6) {
      const sy = groundY(sx + cameraX);
      if (sx === -20) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.strokeStyle = "#f7fdff";
    ctx.lineWidth = 13;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.strokeStyle = "#bceaff";
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  function drawPickup(item) {
    if (item.taken) return;
    const x = item.x - cameraX;
    const y = item.y;
    if (x < -40 || x > W + 40) return;

    if (item.type === "gift") {
      roundedRect(x - 13, y - 12, 26, 24, 4, "#d52d38");
      ctx.fillStyle = "#ffd64e";
      ctx.fillRect(x - 3, y - 12, 6, 24);
      ctx.fillRect(x - 13, y - 3, 26, 6);
      ctx.strokeStyle = "#fff0a8";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x - 4, y - 17, 6, Math.PI, 0);
      ctx.arc(x + 5, y - 17, 6, Math.PI, 0);
      ctx.stroke();
    } else {
      ctx.fillStyle = "#ffcf32";
      ctx.strokeStyle = "#a9630b";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#a9630b";
      ctx.font = "bold 16px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("$", x, y + 6);
    }
  }

  function drawWheels(wheels) {
    for (const wheel of wheels) {
      const wx = wheel.position.x - cameraX;
      const wy = wheel.position.y;
      const radius = wheel.circleRadius || 25;
      ctx.save();
      ctx.translate(wx, wy);
      ctx.rotate(wheel.angle);
      ctx.fillStyle = "#151a20";
      ctx.strokeStyle = "#626c75";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (let tread = 0; tread < 12; tread++) {
        ctx.save();
        ctx.rotate(tread * Math.PI / 6);
        roundedRect(-3, -radius + 2, 6, 7, 2, "#343b43");
        ctx.restore();
      }
      ctx.strokeStyle = "#8995a0";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.69, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#aeb9c4";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.53, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#53606b";
      ctx.lineWidth = 2.5;
      for (let a = 0; a < 6; a++) {
        const angle = a * Math.PI / 3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * 3, Math.sin(angle) * 3);
        ctx.lineTo(Math.cos(angle) * radius * 0.4, Math.sin(angle) * radius * 0.4);
        ctx.stroke();
      }
      ctx.fillStyle = "#dce7ef";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.13, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawSantaHead(x = 0, y = 0, scale = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    if (face.complete && face.naturalWidth > 0) {
      ctx.fillStyle = "#d99a77";
      ctx.beginPath();
      ctx.ellipse(-1.5, -68, 20, 24, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(-1.5, -68, 20, 24, 0, 0, Math.PI * 2);
      ctx.clip();
      const sourceWidth = Math.min(face.naturalWidth, face.naturalHeight * 0.82);
      const sourceX = (face.naturalWidth - sourceWidth) / 2;
      ctx.drawImage(face, sourceX, 0, sourceWidth, face.naturalHeight, -24, -92, 45, 48);
      ctx.restore();
    } else {
      ctx.fillStyle = "#efc29d";
      ctx.beginPath();
      ctx.arc(-2, -67, 19, 0, Math.PI * 2);
      ctx.fill();
    }

    // White beard and moustache frame the supplied face without covering it.
    ctx.fillStyle = "#fff7e8";
    ctx.beginPath();
    ctx.moveTo(-19, -55);
    ctx.quadraticCurveTo(-22, -45, -15, -40);
    ctx.quadraticCurveTo(-5, -35, 3, -42);
    ctx.quadraticCurveTo(12, -36, 18, -47);
    ctx.lineTo(16, -55);
    ctx.quadraticCurveTo(7, -49, 0, -54);
    ctx.quadraticCurveTo(-10, -49, -19, -55);
    ctx.fill();

    // Santa hat sits above the portrait.
    ctx.fillStyle = "#d92732";
    ctx.beginPath();
    ctx.moveTo(-27, -85);
    ctx.quadraticCurveTo(-8, -111, 17, -88);
    ctx.lineTo(-27, -85);
    ctx.fill();
    roundedRect(-29, -88, 49, 7, 4, "#fff7e8");
    ctx.fillStyle = "#fff7e8";
    ctx.beginPath();
    ctx.arc(17, -94, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawSleighDriver() {
    // The coat is shaped like a seated torso and disappears behind the sleigh rim.
    const coat = ctx.createLinearGradient(-25, -56, 24, -6);
    coat.addColorStop(0, "#f24842");
    coat.addColorStop(0.6, "#ca2734");
    coat.addColorStop(1, "#8f1a2b");
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(-25, -51);
    ctx.quadraticCurveTo(-19, -59, -8, -56);
    ctx.lineTo(11, -56);
    ctx.quadraticCurveTo(24, -53, 26, -42);
    ctx.lineTo(29, -13);
    ctx.quadraticCurveTo(4, -7, -27, -13);
    ctx.lineTo(-29, -39);
    ctx.closePath();
    ctx.fill();

    // Collar, coat seam, belt and buckle give the torso a clear seated shape.
    ctx.fillStyle = "#fff6e6";
    ctx.beginPath();
    ctx.moveTo(-18, -52);
    ctx.lineTo(-8, -43);
    ctx.lineTo(-1, -51);
    ctx.lineTo(8, -43);
    ctx.lineTo(17, -52);
    ctx.lineTo(11, -56);
    ctx.lineTo(-11, -56);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#7f1825";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1, -39);
    ctx.lineTo(1, -15);
    ctx.stroke();
    ctx.fillStyle = "#202a34";
    ctx.fillRect(-22, -23, 44, 5);
    ctx.fillStyle = "#f2cc58";
    ctx.fillRect(-4, -25, 10, 9);

    // Bent sleeves rest over the sleigh rim as Santa holds both reins.
    ctx.lineCap = "round";
    ctx.strokeStyle = "#b91f31";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(-20, -43);
    ctx.quadraticCurveTo(-8, -34, 9, -29);
    ctx.lineTo(37, -22);
    ctx.moveTo(13, -43);
    ctx.quadraticCurveTo(26, -34, 35, -26);
    ctx.lineTo(41, -19);
    ctx.stroke();
    ctx.strokeStyle = "#fff4e1";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(31, -23);
    ctx.lineTo(39, -22);
    ctx.moveTo(36, -20);
    ctx.lineTo(43, -19);
    ctx.stroke();

    drawSantaHead(-3, 3, 0.88);

    // Small hands sit on the reins in front of the coat.
    ctx.fillStyle = "#e5a27b";
    ctx.beginPath();
    ctx.ellipse(39, -22, 5, 4, -0.2, 0, Math.PI * 2);
    ctx.ellipse(44, -19, 5, 4, 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawJeepDriver() {
    // Seat and torso sit below the window line so the driver feels inside the cab.
    roundedRect(-35, -45, 17, 33, 6, "#273746");
    const coat = ctx.createLinearGradient(-26, -42, 5, -18);
    coat.addColorStop(0, "#ee3c3b");
    coat.addColorStop(1, "#a91d2b");
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(-29, -38);
    ctx.quadraticCurveTo(-23, -43, -15, -42);
    ctx.quadraticCurveTo(-4, -41, 2, -33);
    ctx.lineTo(4, -17);
    ctx.lineTo(-31, -17);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fff5df";
    ctx.beginPath();
    ctx.moveTo(-20, -39);
    ctx.lineTo(-12, -31);
    ctx.lineTo(-5, -39);
    ctx.lineTo(-9, -42);
    ctx.lineTo(-17, -42);
    ctx.closePath();
    ctx.fill();
    roundedRect(-31, -21, 35, 4, 2, "#fff3df");
    roundedRect(-13, -22, 8, 6, 2, "#f6d05a");

    // Bent red sleeves reach forward to the steering wheel.
    ctx.lineCap = "round";
    ctx.strokeStyle = "#c92734";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(-24, -33);
    ctx.lineTo(-13, -27);
    ctx.lineTo(3, -25);
    ctx.moveTo(-8, -33);
    ctx.lineTo(1, -29);
    ctx.lineTo(15, -27);
    ctx.stroke();
    ctx.strokeStyle = "#fff4e1";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-1, -26);
    ctx.lineTo(4, -25);
    ctx.moveTo(11, -27);
    ctx.lineTo(16, -26);
    ctx.stroke();
    ctx.strokeStyle = "#182733";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(12, -25, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#e6a57f";
    for (const hand of [[4, -24], [17, -25]]) {
      ctx.beginPath();
      ctx.arc(hand[0], hand[1], 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // A compact head, Santa hat and the supplied portrait sit naturally above the coat.
    ctx.fillStyle = "#d99a77";
    ctx.beginPath();
    ctx.ellipse(-14, -51, 11, 14, -0.05, 0, Math.PI * 2);
    ctx.fill();
    if (face.complete && face.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(-14, -51, 10, 13, 0, 0, Math.PI * 2);
      ctx.clip();
      const side = Math.min(face.naturalWidth * 0.72, face.naturalHeight * 0.76);
      const sourceX = (face.naturalWidth - side) / 2;
      ctx.drawImage(face, sourceX, 8, side, side, -24, -65, 20, 28);
      ctx.restore();
    }
    ctx.fillStyle = "#d92732";
    ctx.beginPath();
    ctx.moveTo(-26, -59);
    ctx.quadraticCurveTo(-20, -77, -5, -68);
    ctx.lineTo(-7, -62);
    ctx.quadraticCurveTo(-18, -67, -26, -59);
    ctx.closePath();
    ctx.fill();
    roundedRect(-27, -63, 23, 5, 3, "#fff7e8");
    ctx.fillStyle = "#fff7e8";
    ctx.beginPath();
    ctx.arc(-5, -70, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#fff7e8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-21, -42);
    ctx.quadraticCurveTo(-14, -37, -8, -42);
    ctx.stroke();
  }

  function drawJeep() {
    // Chunky red 4x4 body with raised fenders and a bright holiday finish.
    const bodyPaint = ctx.createLinearGradient(0, -34, 0, 18);
    bodyPaint.addColorStop(0, "#ff5147");
    bodyPaint.addColorStop(0.42, "#df2933");
    bodyPaint.addColorStop(1, "#a71627");
    ctx.fillStyle = bodyPaint;
    ctx.beginPath();
    ctx.moveTo(-68, -20);
    ctx.lineTo(-59, -31);
    ctx.lineTo(43, -31);
    ctx.lineTo(61, -20);
    ctx.lineTo(68, 10);
    ctx.lineTo(59, 16);
    ctx.lineTo(-63, 16);
    ctx.lineTo(-70, 8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#7e1825";
    ctx.lineWidth = 3;
    ctx.stroke();

    // Heavy bumpers, running board and the square front grille.
    roundedRect(-70, 8, 139, 8, 3, "#343d48");
    roundedRect(60, -13, 10, 24, 3, "#343d48");
    ctx.fillStyle = "#e8eef3";
    ctx.fillRect(62, -8, 3, 14);
    ctx.fillRect(67, -8, 2, 14);
    ctx.fillRect(72, -8, 2, 14);
    roundedRect(63, -23, 8, 8, 3, "#fff3a0");
    roundedRect(-70, -23, 8, 8, 3, "#fff3a0");
    ctx.fillStyle = "#d7e6f2";
    ctx.fillRect(-51, 12, 104, 3);

    // Cab frame and windows.
    const cabPaint = ctx.createLinearGradient(-30, -65, 31, -20);
    cabPaint.addColorStop(0, "#fa493e");
    cabPaint.addColorStop(1, "#b31c2c");
    ctx.fillStyle = cabPaint;
    ctx.beginPath();
    ctx.moveTo(-39, -28);
    ctx.lineTo(-34, -58);
    ctx.quadraticCurveTo(-32, -64, -24, -64);
    ctx.lineTo(18, -64);
    ctx.lineTo(36, -31);
    ctx.lineTo(34, -25);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#76212a";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#78c9ec";
    ctx.beginPath();
    ctx.moveTo(-28, -57);
    ctx.lineTo(-3, -57);
    ctx.lineTo(-3, -32);
    ctx.lineTo(-32, -32);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(1, -57);
    ctx.lineTo(15, -57);
    ctx.lineTo(29, -32);
    ctx.lineTo(1, -32);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#172636";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-2, -59);
    ctx.lineTo(-2, -29);
    ctx.moveTo(16, -59);
    ctx.lineTo(33, -28);
    ctx.stroke();

    drawJeepDriver();

    // Wide wheel arches, door detail and a holly wreath.
    ctx.strokeStyle = "#ff8478";
    ctx.lineWidth = 5;
    for (const wheelX of [-39, 39]) {
      ctx.beginPath();
      ctx.arc(wheelX, 49, 30, Math.PI, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = "#8f1c2b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, -18);
    ctx.lineTo(12, 9);
    ctx.moveTo(-64, -12);
    ctx.lineTo(58, -12);
    ctx.stroke();
    ctx.strokeStyle = "#178451";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(25, -3, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#e63a42";
    for (const berry of [[18, -9], [28, -11], [33, -2], [23, 5]]) {
      ctx.beginPath();
      ctx.arc(berry[0], berry[1], 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // A row of festive bulbs follows the hood and the cab roof.
    const bulbs = [[-45, -29], [-28, -29], [-11, -29], [6, -29], [23, -29], [39, -28], [-24, -65], [-7, -65], [10, -65]];
    for (let i = 0; i < bulbs.length; i++) {
      ctx.fillStyle = ["#ffe15a", "#6cf3ff", "#ff7280"][i % 3];
      ctx.beginPath();
      ctx.arc(bulbs[i][0], bulbs[i][1], 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Gift sacks ride behind Santa in the cargo area.
    roundedRect(-61, -47, 18, 17, 4, "#18804e");
    roundedRect(-47, -42, 15, 13, 3, "#e7aa31");
    ctx.fillStyle = "#e64a45";
    ctx.beginPath();
    ctx.arc(-52, -46, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawReindeer(x, y, scale, phase = 0) {
    const stride = Math.sin(performance.now() * 0.016 + phase) * 5;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Legs are drawn first so the body sits over their joints.
    ctx.strokeStyle = "#754326";
    ctx.lineWidth = 5;
    for (const leg of [-18, -4, 12, 25]) {
      ctx.beginPath();
      ctx.moveTo(leg, 5);
      ctx.lineTo(leg + stride * (leg < 0 ? 1 : -1) * 0.22, 21);
      ctx.lineTo(leg + stride * (leg < 0 ? 1 : -1) * 0.35, 28);
      ctx.stroke();
    }

    ctx.fillStyle = "#8b542d";
    ctx.beginPath();
    ctx.ellipse(2, 0, 31, 15, -0.04, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(19, -8);
    ctx.quadraticCurveTo(27, -14, 30, -29);
    ctx.lineTo(40, -33);
    ctx.lineTo(43, -20);
    ctx.lineTo(34, -9);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#a86d40";
    ctx.beginPath();
    ctx.ellipse(43, -31, 13, 9, -0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(54, -27, 7, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Antlers, ears and bright Christmas harness.
    ctx.fillStyle = "#d7b587";
    ctx.beginPath();
    ctx.moveTo(37, -38);
    ctx.lineTo(31, -50);
    ctx.lineTo(35, -59);
    ctx.lineTo(39, -50);
    ctx.lineTo(46, -56);
    ctx.lineTo(43, -46);
    ctx.lineTo(49, -39);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(45, -38);
    ctx.lineTo(48, -50);
    ctx.lineTo(55, -55);
    ctx.lineTo(53, -45);
    ctx.lineTo(60, -39);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fff7e8";
    ctx.beginPath();
    ctx.arc(46, -33, 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#c92832";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(27, -20);
    ctx.lineTo(35, -13);
    ctx.lineTo(41, -20);
    ctx.stroke();
    ctx.fillStyle = phase === 0 ? "#e52b35" : "#f4c44e";
    ctx.beginPath();
    ctx.arc(39, -13, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawSleigh(worldX, worldY, angle) {
    const isGrounded = car.groundedWheels.size > 0;
    const cosAngle = Math.cos(angle) || 1;
    const sinAngle = Math.sin(angle);
    const floorY = (offsetX, clearance) => {
      const worldDelta = groundY(worldX + offsetX) - worldY - clearance;
      return (worldDelta - sinAngle * offsetX) / cosAngle;
    };
    const runnerFloor = Math.min(floorY(-40, 14), floorY(0, 14), floorY(40, 14));
    const runnerOffset = isGrounded ? runnerFloor - 27 : 42;
    const leadY = isGrounded ? floorY(100, 14) - 28 - runnerOffset : 4;
    const secondY = isGrounded ? floorY(153, 14) - 28 * 0.84 - runnerOffset : -4;

    ctx.save();
    ctx.translate(0, runnerOffset);
    // Reindeer lead the sleigh; reins join them to the front bow.
    drawReindeer(100, leadY, 1, 0);
    drawReindeer(153, secondY, 0.84, 1.4);
    ctx.strokeStyle = "#e7c66b";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(42, -13);
    ctx.quadraticCurveTo(70, -24, 91, -35);
    ctx.moveTo(43, -7);
    ctx.quadraticCurveTo(100, -6, 145, -25);
    ctx.stroke();

    drawSleighDriver();

    // Curved red sleigh with gold runners and white fur rim.
    ctx.fillStyle = "#b71f32";
    ctx.beginPath();
    ctx.moveTo(-61, -18);
    ctx.lineTo(41, -18);
    ctx.quadraticCurveTo(57, -18, 65, -39);
    ctx.lineTo(61, -10);
    ctx.quadraticCurveTo(57, 10, 38, 13);
    ctx.lineTo(-48, 13);
    ctx.quadraticCurveTo(-62, 8, -61, -18);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#f2cf68";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-63, 17);
    ctx.lineTo(43, 17);
    ctx.quadraticCurveTo(62, 17, 64, -1);
    ctx.moveTo(42, 17);
    ctx.quadraticCurveTo(54, 25, 37, 27);
    ctx.lineTo(-42, 27);
    ctx.quadraticCurveTo(-65, 27, -63, 17);
    ctx.stroke();
    ctx.strokeStyle = "#fff7e8";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-57, -18);
    ctx.lineTo(41, -18);
    ctx.stroke();
    ctx.fillStyle = "#ffd64e";
    ctx.beginPath();
    ctx.arc(-39, -3, 3, 0, Math.PI * 2);
    ctx.arc(28, -3, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCar() {
    const { chassis, wheels } = car;
    const x = chassis.position.x - cameraX;
    const y = chassis.position.y;

    if (rideMode === "jeep") drawWheels(wheels);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(chassis.angle);
    if (rideMode === "sleigh") drawSleigh(chassis.position.x, chassis.position.y, chassis.angle);
    else drawJeep();
    ctx.restore();
  }

  function draw() {
    drawBackground();

    // A warm village and lit trees drift behind the moving course.
    for (let i = -1; i < 6; i++) {
      const x = (i * 250 - ((cameraX * 0.1) % 1500) + 1500) % 1500 - 120;
      drawHouse(x, 382 + (i % 2) * 5, 0.78 + (i % 3) * 0.08, i);
      if (i % 2 === 0) drawPine(x + 104, 392, 0.58, i + 2);
    }

    drawTerrain();
    for (const item of pickups) drawPickup(item);
    drawCar();
    drawGameHud();
  }

  function frame(timestamp) {
    if (!previousFrame) previousFrame = timestamp;
    const delta = Math.min(MAX_FRAME_DELTA, timestamp - previousFrame);
    previousFrame = timestamp;

    if (started && !paused && !gameOver) {
      accumulator += delta;
      let steps = 0;
      // A cap prevents a slow tab from entering a catch-up/freeze spiral.
      while (accumulator >= FIXED_STEP && steps < 3) {
        fixedUpdate();
        accumulator -= FIXED_STEP;
        steps++;
      }
      if (steps === 3 && accumulator >= FIXED_STEP) accumulator = 0;
    } else {
      accumulator = 0;
    }

    draw();
    requestAnimationFrame(frame);
  }

  function bindHoldButton(id, keyName) {
    const button = document.getElementById(id);
    const press = event => {
      event.preventDefault();
      activePointers[keyName].add(event.pointerId);
      refreshInputs();
      if (button.setPointerCapture && event.pointerId !== undefined) {
        button.setPointerCapture(event.pointerId);
      }
    };
    const release = event => {
      event.preventDefault();
      releasePointer(event.pointerId);
    };
    button.addEventListener("pointerdown", press);
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(type => {
      button.addEventListener(type, release);
    });
  }

  window.addEventListener("keydown", event => {
    const key = event.key.toLowerCase();
    if (["arrowright", "arrowleft", "arrowdown", " "].includes(key)) event.preventDefault();
    if (key === "enter" && !event.repeat) {
      event.preventDefault();
      startGame();
      return;
    }
    if (key === "p" && !event.repeat) {
      togglePause();
      return;
    }
    if (["arrowright", "arrowleft", "arrowdown", " ", "a", "d", "s"].includes(key)) {
      pressedKeys.add(key);
      refreshInputs();
    }
    if (key === "r") {
      reset();
      startGame();
    }
    if (key === "v" && !event.repeat) toggleRideMode();
  });

  window.addEventListener("keyup", event => {
    const key = event.key.toLowerCase();
    pressedKeys.delete(key);
    refreshInputs();
  });
  window.addEventListener("blur", clearInputs);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearInputs();
  });

  bindHoldButton("gas", "gas");
  bindHoldButton("brake", "brake");
  bindHoldButton("reverse", "reverse");
  window.addEventListener("pointerup", event => releasePointer(event.pointerId));
  window.addEventListener("pointercancel", event => releasePointer(event.pointerId));
  ui.start.addEventListener("click", startGame);
  ui.rideMode.addEventListener("click", toggleRideMode);
  if (ui.pause) ui.pause.addEventListener("click", togglePause);
  document.getElementById("restart").addEventListener("click", () => {
    reset();
    startGame();
  });

  reset();
  requestAnimationFrame(frame);
})(); 
