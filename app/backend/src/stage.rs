use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
struct Display {
    bounds: Rect,
}

pub fn restore(args: &Value) -> Result<Value> {
    let (Some(x), Some(y)) = (args[0]["x"].as_f64(), args[0]["y"].as_f64()) else {
        return Ok(Value::Null);
    };
    let size = args[1].as_f64().context("Invalid character size.")?;
    let displays: Vec<Display> = serde_json::from_value(args[2].clone())?;
    let mut bounds = Rect {
        x: js_round(x),
        y: js_round(y),
        width: size,
        height: size,
    };
    if displays.iter().any(|display| {
        let screen = display.bounds;
        bounds.x < screen.x + screen.width
            && bounds.x + size > screen.x
            && bounds.y < screen.y + screen.height
            && bounds.y + size > screen.y
    }) {
        return Ok(serde_json::to_value(bounds)?);
    }
    let distance = |screen: Rect| {
        let x = bounds.x + size / 2.0;
        let y = bounds.y + size / 2.0;
        (screen.x - x)
            .max(x - screen.x - screen.width)
            .max(0.0)
            .powi(2)
            + (screen.y - y)
                .max(y - screen.y - screen.height)
                .max(0.0)
                .powi(2)
    };
    if let Some(screen) = displays
        .iter()
        .map(|display| display.bounds)
        .min_by(|a, b| distance(*a).total_cmp(&distance(*b)))
    {
        bounds.x = bounds
            .x
            .clamp(screen.x, screen.x + (screen.width - size).max(0.0));
        bounds.y = bounds
            .y
            .clamp(screen.y, screen.y + (screen.height - size).max(0.0));
    }
    Ok(serde_json::to_value(bounds)?)
}

fn js_round(value: f64) -> f64 {
    (value + 0.5).floor()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn restores_partial_and_negative_placements_and_recovers_oversized_windows() -> Result<()> {
        let primary = json!({ "bounds": {"x":0, "y":0, "width":1920, "height":1080} });
        let secondary = json!({ "bounds": {"x":-1280, "y":0, "width":1280, "height":1024} });
        for (x, expected) in [(-1100.5, -1100.0), (1900.0, 1900.0), (3000.0, 1660.0)] {
            let args = json!([{ "x": x, "y": 500 }, 260, [&primary, &secondary]]);
            assert_eq!(restore(&args)?["x"], json!(expected));
        }
        let args = json!([{ "x":3000, "y":500 }, 2500, [primary]]);
        assert_eq!(
            restore(&args)?,
            json!({"x":0.0, "y":0.0, "width":2500.0, "height":2500.0})
        );
        Ok(())
    }
}
