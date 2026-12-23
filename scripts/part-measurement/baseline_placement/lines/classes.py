"""Ink classes of the stroke-role segmentation model (same order as the model output channels)."""
CLASSES = ("background", "outline", "dimension", "extension", "leader", "text",
           "center", "hidden", "arrow_arm", "hatch", "frame")
BG, OUT, DIM, EXT, LEAD, TEXT, CENTER, HIDDEN, ARROW, HATCH, FRAME = range(len(CLASSES))
