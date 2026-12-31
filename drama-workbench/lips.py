"""Track a speaking mouth in a local 24 fps shot and match articulation to the selected voice."""
import json
import sys

import cv2
import numpy as np


class LostFace(Exception):
    """The active speaker cannot be identified reliably."""


def articulation(samples, count):
    # One 24 fps frame spans 1000 samples. Use overlapping windows to soften transitions.
    padded = np.pad(samples, (500, 2500))
    window = np.hanning(2000)
    spectrum = np.array([np.abs(np.fft.rfft(padded[i * 1000:i * 1000 + 2000] * window))
                         for i in range(count)])
    low = spectrum[:, 10:45].sum(axis=1)
    middle = spectrum[:, 45:110].sum(axis=1)
    high = spectrum[:, 110:320].sum(axis=1)
    power = low + middle + high * 0.3
    reference = np.percentile(power[power > 1], 92) if np.any(power > 1) else 1
    level = np.clip((power / reference - 0.045) * 1.5, 0, 1) ** 0.6
    opened = level * (0.35 + 0.65 * middle / (middle + 0.34 * high + 1))
    rounded = level * np.clip((low - high) / (power + 1), -0.5, 0.9)
    return np.stack([np.convolve(x, [0.22, 0.56, 0.22], 'same') for x in (opened, rounded)], axis=1)


def find_mouth(frame, model_path):
    import mediapipe as mp
    vision = mp.tasks.vision
    options = vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=model_path), num_faces=2)
    with vision.FaceLandmarker.create_from_options(options) as detector:
        faces = detector.detect(mp.Image(image_format=mp.ImageFormat.SRGB,
                                           data=cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))).face_landmarks
    if len(faces) != 1:
        raise LostFace
    return np.array([[faces[0][i].x, faces[0][i].y] for i in (61, 291)])


def track(prev, gray, corners):
    # Estimate rigid head motion around the lips. Exclude the opening itself from tracking.
    centre = corners.mean(axis=0)
    width = np.linalg.norm(corners[1] - corners[0])
    mask = np.zeros_like(gray)
    cv2.circle(mask, tuple(centre.astype(int)), int(max(58, width * 1.7)), 255, -1)
    cv2.circle(mask, tuple(centre.astype(int)), int(width * 0.59), 0, -1)
    points = cv2.goodFeaturesToTrack(prev, 70, 0.012, max(3, width / 14), mask=mask)
    if points is None or len(points) < 5:
        raise LostFace
    dest, found, err = cv2.calcOpticalFlowPyrLK(prev, gray, points, None, winSize=(25, 25), maxLevel=3)
    valid = ((found == 1) & (err < 28)).ravel()
    if valid.sum() < 5:
        raise LostFace
    transform, support = cv2.estimateAffinePartial2D(points[valid], dest[valid], ransacReprojThreshold=2.4)
    if transform is None or support.sum() < max(4, valid.sum() * 0.38):
        raise LostFace
    moved = cv2.transform(corners[None], transform)[0]
    scale = np.linalg.norm(moved[1] - moved[0]) / width
    if not 0.87 < scale < 1.14 or np.linalg.norm(moved.mean(axis=0) - centre) > width * 0.53:
        raise LostFace
    return moved


def articulate(frame, corners, opened, rounded):
    centre = corners.mean(axis=0)
    axis = corners[1] - corners[0]
    width = np.linalg.norm(axis)
    h, w = frame.shape[:2]
    if width < 10 or width > w * 0.65 or not np.all((corners >= 0) & (corners < [w, h])):
        raise LostFace
    x0, y0 = np.maximum(0, np.floor(centre - width)).astype(int)
    x1, y1 = np.minimum([w, h], np.ceil(centre + width)).astype(int)
    roi = frame[y0:y1, x0:x1]
    y, x = np.indices(roi.shape[:2], dtype=np.float32)
    dx, dy = x + x0 - centre[0], y + y0 - centre[1]
    a, b = axis / width
    u, v = (a * dx + b * dy) / width, (a * dy - b * dx) / width
    # Model the opening along the lip axis. Move the jaw more than the upper lip.
    envelope = np.clip(1 - (u / 0.60) ** 2, 0, 1) ** 2
    jaw = envelope * np.exp(-((v - 0.06) / 0.33) ** 2)
    gap = (0.115 * opened - 0.019) * jaw
    shift = gap * (0.27 + 0.72 * np.tanh(28 * v))
    purse = 0.14 * rounded * u * np.exp(-((u / 0.53) ** 4 + (v / 0.28) ** 2))
    sample_x = x + width * (a * purse + b * shift)
    sample_y = y + width * (b * purse - a * shift)
    moved = cv2.remap(roi, sample_x.astype('f'), sample_y.astype('f'), cv2.INTER_CUBIC,
                      borderMode=cv2.BORDER_REPLICATE)
    inner = np.clip((gap * 0.52 - abs(v - gap * 0.28)) * width, 0, 1) * opened * 0.58
    roi[:] = np.clip(moved * (1 - inner[:, :, None]), 0, 255).astype('uint8')


def render():
    anchor = json.load(sys.stdin)
    video = cv2.VideoCapture('face.avi')
    count = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
    if not 3 <= count <= 1440:
        raise LostFace
    samples = np.fromfile('mouth.raw', dtype='<i2').astype('f') / 32768
    motion = articulation(samples, count)
    if not np.any(motion[:, 0] > 0.1):
        raise LostFace
    width, height = (int(video.get(i)) for i in (cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT))
    output = cv2.VideoWriter('matched.avi', cv2.VideoWriter_fourcc(*'FFV1'), 24, (width, height))
    if not output.isOpened():
        raise RuntimeError('video encoder unavailable')
    previous = None
    try:
        for opened, rounded in motion:
            ok, frame = video.read()
            if not ok:
                raise LostFace
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            if previous is None:
                points = find_mouth(frame, sys.argv[1]) if anchor is None else np.array(anchor)
                corners = (points * [width, height]).astype('f')
            else:
                corners = track(previous, gray, corners)
            previous = gray
            articulate(frame, corners, opened, rounded)
            output.write(frame)
    finally:
        output.release()
        video.release()


if __name__ == '__main__':
    cv2.setNumThreads(2)
    try:
        render()
        print('ok')
    except LostFace:
        print('tracking')
