# -*- coding: utf-8 -*-
"""Minimal GLB (glTF 2.0 binary) writer: float32 attributes, uint16/32 indices, embedded PNG/JPEG textures."""
import json, struct
import numpy as np


class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.views = []
        self.accessors = []
        self.materials = []
        self.textures = []
        self.images = []
        self.samplers = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        self.meshes = []
        self.nodes = []

    def add_view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin += data
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            v["target"] = target
        self.views.append(v)
        return len(self.views) - 1

    def add_accessor(self, arr, comp, typ, target=None, minmax=False):
        arr = np.ascontiguousarray(arr)
        bv = self.add_view(arr.tobytes(), target)
        acc = {"bufferView": bv, "componentType": comp, "count": int(arr.shape[0]), "type": typ}
        if minmax:
            acc["min"] = [float(x) for x in arr.min(0)]
            acc["max"] = [float(x) for x in arr.max(0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def add_image(self, data, name=""):
        magic = data[:4]
        mime = "image/png" if magic == b"\x89PNG" else "image/jpeg"
        bv = self.add_view(data)
        self.images.append({"bufferView": bv, "mimeType": mime, "name": name})
        self.textures.append({"source": len(self.images) - 1, "sampler": 0})
        return len(self.textures) - 1

    def add_material(self, name, color=(0.8, 0.8, 0.8), tex=None, rough=0.88, metal=0.0):
        pbr = {"baseColorFactor": [float(color[0]), float(color[1]), float(color[2]), 1.0],
               "metallicFactor": metal, "roughnessFactor": rough}
        if tex is not None:
            pbr["baseColorTexture"] = {"index": tex}
            pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
        self.materials.append({"name": name, "pbrMetallicRoughness": pbr, "doubleSided": True})
        return len(self.materials) - 1

    def add_mesh(self, name, prims):
        # prims: list of dict(attributes={POSITION:acc, NORMAL:acc, ...}, indices=acc, material=int|None)
        self.meshes.append({"name": name, "primitives": prims})
        self.nodes.append({"name": name, "mesh": len(self.meshes) - 1})
        return len(self.meshes) - 1

    def write(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        gltf = {
            "asset": {"version": "2.0", "generator": "chizhou-miniglb"},
            "scene": 0,
            "scenes": [{"nodes": list(range(len(self.nodes)))}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.views,
            "buffers": [{"byteLength": len(self.bin)}],
        }
        if self.textures:
            gltf["textures"] = self.textures
            gltf["images"] = self.images
            gltf["samplers"] = self.samplers
        jb = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        while len(jb) % 4:
            jb += b" "
        total = 12 + 8 + len(jb) + 8 + len(self.bin)
        with open(path, "wb") as f:
            f.write(struct.pack("<4sII", b"glTF", 2, total))
            f.write(struct.pack("<I4s", len(jb), b"JSON"))
            f.write(jb)
            f.write(struct.pack("<I4s", len(self.bin), b"BIN\x00"))
            f.write(self.bin)
        return total
