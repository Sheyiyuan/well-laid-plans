import assert from "node:assert/strict";
import test from "node:test";
import {
  computeMatrixLayout,
  computeTaskCellAnchor,
  DOT_SEPARATION_X,
  DOT_SEPARATION_Y,
  MAX_VISIBLE_DOTS_PER_CELL,
  OVERFLOW_SEPARATION_X,
  OVERFLOW_SEPARATION_Y,
  PRIORITY_BOUNDS,
  URGENCY_BOUNDS,
} from "../web/src/components/matrix/layout.js";
import type { Priority, Task, Urgency } from "../web/src/lib/types.js";

function makeTask(overrides: Partial<Task> & { code: string }): Task {
  return {
    id: overrides.id ?? overrides.code,
    code: overrides.code,
    projectId: overrides.projectId ?? "proj-a",
    title: overrides.title ?? `Task ${overrides.code}`,
    bucket: overrides.bucket ?? "ready",
    priority: overrides.priority ?? "P1",
    urgency: overrides.urgency ?? "soon",
    type: overrides.type ?? "feature",
    tags: overrides.tags ?? [],
    dependsOn: overrides.dependsOn ?? [],
    externalRefs: overrides.externalRefs ?? [],
  };
}

function normalizedDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rx: number,
  ry: number
): number {
  return Math.hypot((ax - bx) / rx, (ay - by) / ry);
}

test("computeTaskCellAnchor is deterministic across calls and task orderings", () => {
  const tasks = [
    makeTask({ id: "t-1", code: "WLP-1", projectId: "proj-alpha", priority: "P1", urgency: "soon" }),
    makeTask({ id: "t-2", code: "WLP-2", projectId: "proj-alpha", priority: "P1", urgency: "soon" }),
    makeTask({ id: "t-3", code: "WLP-3", projectId: "proj-beta", priority: "P1", urgency: "soon" }),
    makeTask({ id: "t-4", code: "WLP-4", projectId: "proj-gamma", priority: "P0", urgency: "urgent" }),
  ];

  for (const task of tasks) {
    const first = computeTaskCellAnchor(task);
    const second = computeTaskCellAnchor({ ...task });
    assert.deepEqual(first, second);
  }

  const forward = computeMatrixLayout(tasks);
  const reversed = computeMatrixLayout([...tasks].reverse());
  const shuffled = computeMatrixLayout([tasks[2], tasks[0], tasks[3], tasks[1]]);

  const byCode = (layout: ReturnType<typeof computeMatrixLayout>) =>
    new Map(layout.points.map((p) => [p.task.code, { x: p.x, y: p.y }]));

  assert.deepEqual(byCode(forward), byCode(reversed));
  assert.deepEqual(byCode(forward), byCode(shuffled));
});

test("single tasks in different projects with identical priority and urgency land at distinct coordinates", () => {
  const taskA = makeTask({
    id: "task-001",
    code: "ALPHA-1",
    projectId: "proj-alpha",
    priority: "P1",
    urgency: "soon",
  });
  const taskB = makeTask({
    id: "task-001",
    code: "BETA-1",
    projectId: "proj-beta",
    priority: "P1",
    urgency: "soon",
  });
  const taskC = makeTask({
    id: "task-001",
    code: "GAMMA-1",
    projectId: "proj-gamma",
    priority: "P1",
    urgency: "soon",
  });

  const layoutA = computeMatrixLayout([taskA]);
  const layoutB = computeMatrixLayout([taskB]);
  const layoutC = computeMatrixLayout([taskC]);

  const posA = layoutA.points[0];
  const posB = layoutB.points[0];
  const posC = layoutC.points[0];

  assert.ok(Math.hypot(posA.x - posB.x, posA.y - posB.y) > 0.5);
  assert.ok(Math.hypot(posA.x - posC.x, posA.y - posC.y) > 0.5);
  assert.ok(Math.hypot(posB.x - posC.x, posB.y - posC.y) > 0.5);
});

test("all points and overflow pills stay strictly inside cell bounds with finite coordinates", () => {
  const priorities: Priority[] = ["P0", "P1", "P2", "P3"];
  const urgencies: Urgency[] = ["none", "normal", "soon", "urgent"];
  const tasks: Task[] = [];

  let seq = 1;
  for (const priority of priorities) {
    for (const urgency of urgencies) {
      // 14 tasks per cell exercises both full visible dot packing and overflow pills across all 16 cells.
      for (let i = 0; i < 14; i++) {
        tasks.push(
          makeTask({
            id: `id-${seq}`,
            code: `T-${seq}`,
            projectId: `proj-${i % 3}`,
            priority,
            urgency,
          })
        );
        seq += 1;
      }
    }
  }

  const { points, overflows } = computeMatrixLayout(tasks);
  assert.equal(overflows.length, 16);
  assert.equal(points.length, 16 * (MAX_VISIBLE_DOTS_PER_CELL - 1));

  for (const point of points) {
    const xb = URGENCY_BOUNDS[point.task.urgency];
    const yb = PRIORITY_BOUNDS[point.task.priority];
    assert.ok(Number.isFinite(point.x), `x is finite for ${point.task.code}`);
    assert.ok(Number.isFinite(point.y), `y is finite for ${point.task.code}`);
    assert.ok(
      point.x >= xb.min && point.x <= xb.max,
      `x=${point.x} within [${xb.min}, ${xb.max}]`
    );
    assert.ok(
      point.y >= yb.min && point.y <= yb.max,
      `y=${point.y} within [${yb.min}, ${yb.max}]`
    );
  }

  for (const cluster of overflows) {
    const xb = URGENCY_BOUNDS[cluster.urgency];
    const yb = PRIORITY_BOUNDS[cluster.priority];
    assert.ok(Number.isFinite(cluster.x), `overflow x finite for ${cluster.key}`);
    assert.ok(Number.isFinite(cluster.y), `overflow y finite for ${cluster.key}`);
    assert.ok(
      cluster.x >= xb.min && cluster.x <= xb.max,
      `overflow x=${cluster.x} within [${xb.min}, ${xb.max}]`
    );
    assert.ok(
      cluster.y >= yb.min && cluster.y <= yb.max,
      `overflow y=${cluster.y} within [${yb.min}, ${yb.max}]`
    );
  }
});

test("in-cell anti-overlap separates 6 to 12 tasks including artificially colliding seeds", () => {
  for (const count of [6, 9, 12]) {
    // Diverse seeds in the tightest cell (P0 x none: 18 x 14)
    const diverseTasks = Array.from({ length: count }, (_, i) =>
      makeTask({
        id: `diverse-${i}`,
        code: `DIV-${String(i).padStart(2, "0")}`,
        projectId: `proj-${i % 4}`,
        priority: "P0",
        urgency: "none",
      })
    );
    const diverseLayout = computeMatrixLayout(diverseTasks);
    assert.equal(diverseLayout.points.length, count);

    for (let i = 0; i < diverseLayout.points.length; i++) {
      for (let j = i + 1; j < diverseLayout.points.length; j++) {
        const a = diverseLayout.points[i];
        const b = diverseLayout.points[j];
        const d = normalizedDistance(
          a.x,
          a.y,
          b.x,
          b.y,
          DOT_SEPARATION_X,
          DOT_SEPARATION_Y
        );
        assert.ok(
          d >= 0.85,
          `diverse (${count}) pair (${i}, ${j}) too close: normalized dist=${d.toFixed(3)}`
        );
      }
    }

    // Artificially identical seeds (same projectId + same id -> exact same starting pixel)
    const collidingTasks = Array.from({ length: count }, (_, i) =>
      makeTask({
        id: "same-seed",
        code: `COL-${String(i).padStart(2, "0")}`,
        projectId: "same-proj",
        priority: "P0",
        urgency: "none",
      })
    );
    const collidingLayout = computeMatrixLayout(collidingTasks);
    assert.equal(collidingLayout.points.length, count);

    for (let i = 0; i < collidingLayout.points.length; i++) {
      for (let j = i + 1; j < collidingLayout.points.length; j++) {
        const a = collidingLayout.points[i];
        const b = collidingLayout.points[j];
        const d = normalizedDistance(
          a.x,
          a.y,
          b.x,
          b.y,
          DOT_SEPARATION_X,
          DOT_SEPARATION_Y
        );
        assert.ok(
          d >= 0.85,
          `colliding (${count}) pair (${i}, ${j}) too close: normalized dist=${d.toFixed(3)}`
        );
      }
    }
  }
});

test("15 tasks in one cell produce 11 points and 1 overflow cluster cleanly separated", () => {
  const tasks = Array.from({ length: 15 }, (_, i) =>
    makeTask({
      id: `ov-${i}`,
      code: `OV-${String(i + 1).padStart(2, "0")}`,
      projectId: `proj-${i % 3}`,
      priority: "P1",
      urgency: "urgent",
    })
  );

  const { points, overflows } = computeMatrixLayout(tasks);

  assert.equal(points.length, 11);
  assert.equal(overflows.length, 1);
  assert.equal(overflows[0].overflowCount, 4);
  assert.equal(overflows[0].tasks.length, 15);

  const pill = overflows[0];
  const xb = URGENCY_BOUNDS[pill.urgency];
  const yb = PRIORITY_BOUNDS[pill.priority];
  assert.ok(pill.x >= xb.min && pill.x <= xb.max);
  assert.ok(pill.y >= yb.min && pill.y <= yb.max);

  for (const point of points) {
    const d = normalizedDistance(
      point.x,
      point.y,
      pill.x,
      pill.y,
      OVERFLOW_SEPARATION_X,
      OVERFLOW_SEPARATION_Y
    );
    assert.ok(
      d >= 0.9,
      `point ${point.task.code} overlaps overflow pill: normalized dist=${d.toFixed(3)}`
    );
  }
});
