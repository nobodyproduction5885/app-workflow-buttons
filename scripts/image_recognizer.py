#!/usr/bin/env python3
"""
Image recognizer service for Workflow Buttons.

This script provides template matching capabilities using OpenCV.
Can be run as:
1. HTTP server (default) - POST /match endpoint
2. CLI tool - python image_recognizer.py <target_json>

Dependencies: opencv-python, numpy, pillow
Install: pip install opencv-python numpy pillow
"""

import argparse
import base64
import io
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Dict, Optional, Tuple

import cv2
import numpy as np
from PIL import Image

REPOSITORY_ROOT = Path(__file__).resolve().parent.parent


def resolve_file_input(raw_path: str) -> Optional[str]:
    """Resolve repository-relative fixture paths without permitting traversal."""
    candidate = Path(raw_path)
    if candidate.is_absolute():
        return str(candidate)

    resolved = (REPOSITORY_ROOT / candidate).resolve()
    try:
        resolved.relative_to(REPOSITORY_ROOT)
    except ValueError:
        return None
    return str(resolved)


def decode_base64_image(b64_data: str) -> np.ndarray:
    """Decode base64 image data to OpenCV format."""
    image_data = base64.b64decode(b64_data)
    pil_image = Image.open(io.BytesIO(image_data))
    # Convert to BGR for OpenCV
    return cv2.cvtColor(np.array(pil_image), cv2.COLOR_RGB2BGR)


def find_template_match(
    screenshot: np.ndarray,
    template: np.ndarray,
    threshold: float = 0.8,
    method: int = cv2.TM_CCOEFF_NORMED,
) -> Optional[Tuple[int, int, float]]:
    """
    Find template in screenshot using template matching.

    Returns:
        Tuple of (x, y, confidence) if match found, None otherwise
    """
    # Convert to grayscale for better matching
    screenshot_gray = cv2.cvtColor(screenshot, cv2.COLOR_BGR2GRAY)
    template_gray = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)

    # Perform template matching
    result = cv2.matchTemplate(screenshot_gray, template_gray, method)
    min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(result)

    # For TM_CCOEFF_NORMED, higher is better
    confidence = max_val
    location = max_loc

    if confidence >= threshold:
        # Get template dimensions
        h, w = template_gray.shape
        # Return center of match
        center_x = location[0] + w // 2
        center_y = location[1] + h // 2
        return (center_x, center_y, confidence)

    return None


def process_match_request(data: Dict) -> Dict:
    """
    Process a template matching request.

    Expected format:
    {
        "target": {"kind": "snip"|"file", "data": "base64...", "path": "..."},
        "screenshot": "base64...",
        "threshold": 0.8 (optional)
    }

    Returns:
    {
        "x": int,
        "y": int,
        "confidence": float
    }
    or
    {
        "error": "message"
    }
    """
    try:
        # Resolve one bounded scene source. File-backed scenes are used by the
        # repository-owned acceptance fixtures so no desktop capture is needed.
        scene = data.get("scene", {})
        if "screenshot" in data:
            screenshot = decode_base64_image(data["screenshot"])
        elif scene.get("kind") == "file" and isinstance(scene.get("path"), str):
            scene_path = resolve_file_input(scene["path"])
            if scene_path is None:
                return {"status": "error"}
            screenshot = cv2.imread(scene_path)
            if screenshot is None:
                return {"status": "error"}
        else:
            return {"status": "error"}

        # Decode template
        target = data.get("target", {})
        if target.get("kind") == "snip":
            if "data" not in target:
                return {"status": "error"}
            template = decode_base64_image(target["data"])
        elif target.get("kind") == "file":
            if not isinstance(target.get("path"), str):
                return {"status": "error"}
            target_path = resolve_file_input(target["path"])
            if target_path is None:
                return {"status": "error"}
            template = cv2.imread(target_path)
            if template is None:
                return {"status": "error"}
        else:
            return {"status": "error"}

        scene_height, scene_width = screenshot.shape[:2]
        target_height, target_width = template.shape[:2]
        if (
            scene_width <= 0
            or scene_height <= 0
            or target_width <= 0
            or target_height <= 0
            or target_width > scene_width
            or target_height > scene_height
            or scene_width > 4096
            or scene_height > 4096
            or target_width > 1024
            or target_height > 1024
        ):
            return {"status": "error"}

        # Get threshold
        threshold = data.get("threshold", 0.8)
        if not isinstance(threshold, (int, float)) or threshold < 0 or threshold > 1:
            threshold = 0.8

        # Perform matching
        result = find_template_match(screenshot, template, threshold)

        if result is None:
            return {
                "status": "not_found",
                "targetWidth": int(target_width),
                "targetHeight": int(target_height),
                "sceneWidth": int(scene_width),
                "sceneHeight": int(scene_height),
            }

        x, y, confidence = result
        return {
            "status": "ok",
            "x": int(x),
            "y": int(y),
            "confidence": float(confidence),
            "targetWidth": int(target_width),
            "targetHeight": int(target_height),
            "sceneWidth": int(scene_width),
            "sceneHeight": int(scene_height),
        }

    except Exception:
        return {"status": "error"}


class ImageRecognizerHandler(BaseHTTPRequestHandler):
    """HTTP request handler for image recognition service."""

    def do_POST(self):
        """Handle POST /match requests."""
        if self.path != "/match":
            self.send_error(404, "Endpoint not found. Use POST /match")
            return

        try:
            content_length = int(self.headers.get("Content-Length", 0))
            if content_length == 0:
                self.send_error(400, "Empty request body")
                return

            body = self.rfile.read(content_length)
            data = json.loads(body)

            result = process_match_request(data)

            if result.get("status") == "error":
                self.send_response(200)  # Still 200, but with error in body
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode())
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode())

        except json.JSONDecodeError:
            self.send_error(400, "Invalid JSON")
        except Exception:
            self.send_error(500, "Server error")

    def log_message(self, format, *args):
        """Log requests to stderr."""
        sys.stderr.write(f"[{self.log_date_time_string()}] {format % args}\n")


def run_http_server(host: str = "127.0.0.1", port: int = 8765):
    """Run HTTP server for image recognition."""
    server = HTTPServer((host, port), ImageRecognizerHandler)
    print(f"Image recognizer server listening on http://{host}:{port}")
    print("POST to /match with JSON: {target: {kind, data|path}, screenshot: base64}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.shutdown()


def run_cli_mode(target_json: str):
    """Run in CLI mode with target JSON from command line."""
    try:
        data = json.loads(target_json)
        result = process_match_request(data)
        print(json.dumps(result))
        sys.exit(1 if result.get("status") == "error" else 0)
    except json.JSONDecodeError:
        print(json.dumps({"status": "error"}))
        sys.exit(1)
    except Exception:
        print(json.dumps({"status": "error"}))
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(
        description="Image recognizer service for Workflow Buttons"
    )
    parser.add_argument(
        "--mode",
        choices=["server", "cli"],
        default="server",
        help="Run mode: server (HTTP) or cli (single request)",
    )
    parser.add_argument(
        "--host", default="127.0.0.1", help="HTTP server host (default: 127.0.0.1)"
    )
    parser.add_argument(
        "--port", type=int, default=8765, help="HTTP server port (default: 8765)"
    )
    parser.add_argument("target_json", nargs="?", help="Target JSON for CLI mode")

    args = parser.parse_args()

    if args.mode == "cli":
        if not args.target_json:
            print("Error: target_json required for CLI mode")
            sys.exit(1)
        run_cli_mode(args.target_json)
    else:
        run_http_server(args.host, args.port)


if __name__ == "__main__":
    main()
