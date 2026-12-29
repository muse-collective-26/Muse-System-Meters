# Muse System Meters

CPU, RAM, GPU, VRAM and GPU temperature meters on ComfyUI's top bar, from Muse Collective.
The same meters as the Muse Director, for every workflow.

- **Hover** a meter for exact numbers (GB, GPU name, power).
- **Click VRAM** while nothing is running to free VRAM (unloads the models; they load again on the next run).
- **White mark** = the peak of the current or last run.
- **Pinned** (after Temp) = RAM ComfyUI keeps pinned for fast model loading, normal. **Shared** = spill: system RAM the
  GPU borrows when VRAM runs short, slower. Both Windows only.
- Red when VRAM is over 95% or the GPU is over 83 °C.
- **Render clock** (after the meters) = how long the current render has been going, for every render ComfyUI runs, whichever
  tab or program queued it. When it ends, it keeps the final time with done / failed / stopped and the peak VRAM.

## Install

Clone into `ComfyUI/custom_nodes/Muse-System-Meters`, install `requirements.txt` (nvidia-ml-py), restart ComfyUI and
refresh the browser. Without nvidia-ml-py, VRAM still shows (from torch) and GPU % / Temp are hidden.
Installed automatically by Muse ComfyUI Easy Install.

Licence: MIT - Muse Collective.
