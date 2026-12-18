export const STUDIO_BRIDGE_PY = `
import addon_utils
import bpy
import hashlib
import json
import os
import sys
import types
import zipfile
import numpy as np

STUDIO_META_TEXT = "__character_studio__.json"

def install_gpu_shim():
    if "gpu" in sys.modules:
        return
    gpu_mod = types.ModuleType("gpu")
    state_mod = types.ModuleType("gpu.state")
    shader_mod = types.ModuleType("gpu.shader")
    batch_mod = types.ModuleType("gpu_extras")
    batch_sub = types.ModuleType("gpu_extras.batch")
    state_mod.blend_set = lambda *a, **k: None
    state_mod.depth_test_set = lambda *a, **k: None
    state_mod.line_width_set = lambda *a, **k: None
    shader_mod.from_builtin = lambda *a, **k: types.SimpleNamespace(bind=lambda: None, uniform_float=lambda *x: None)
    batch_sub.batch_for_shader = lambda *a, **k: types.SimpleNamespace(draw=lambda *x: None)
    gpu_mod.state = state_mod
    gpu_mod.shader = shader_mod
    batch_mod.batch = batch_sub
    sys.modules["gpu"] = gpu_mod
    sys.modules["gpu.state"] = state_mod
    sys.modules["gpu.shader"] = shader_mod
    sys.modules["gpu_extras"] = batch_mod
    sys.modules["gpu_extras.batch"] = batch_sub

def get_view3d_override(active_object=None, selected_objects=None):
    override = {}
    for wm in bpy.data.window_managers:
        for win in wm.windows:
            for area in win.screen.areas:
                if area.type == "VIEW_3D":
                    region = next((r for r in area.regions if r.type == "WINDOW"), area.regions[-1])
                    override = {
                        "window": win,
                        "screen": win.screen,
                        "area": area,
                        "region": region,
                        "space_data": area.spaces.active,
                    }
                    break
            if override:
                break
        if override:
            break
    if active_object is not None:
        override["active_object"] = active_object
        override["object"] = active_object
    if selected_objects is not None:
        override["selected_objects"] = list(selected_objects)
        override["selected_editable_objects"] = list(selected_objects)
    return override

def write_studio_metadata(meta_dict):
    txt = bpy.data.texts.get(STUDIO_META_TEXT)
    if txt is None:
        txt = bpy.data.texts.new(STUDIO_META_TEXT)
    txt.use_fake_user = True
    txt.clear()
    txt.write(json.dumps(meta_dict, indent=2))

def read_studio_metadata():
    txt = bpy.data.texts.get(STUDIO_META_TEXT)
    if txt is None:
        return None
    try:
        return json.loads(txt.as_string())
    except Exception:
        return None

def open_blend(filepath):
    bpy.ops.wm.open_mainfile(filepath=filepath)
    return {"metadata": read_studio_metadata(), "objects": [o.name for o in bpy.data.objects]}

def save_blend(filepath, metadata=None):
    if metadata is not None:
        write_studio_metadata(metadata)
    bpy.ops.wm.save_as_mainfile(filepath=filepath, compress=True)
    return {"filepath": filepath, "bytes": os.path.getsize(filepath)}

def install_addon_zip(zip_path, target_dir="/opfs/addons"):
    os.makedirs(target_dir, exist_ok=True)
    if target_dir not in sys.path:
        sys.path.insert(0, target_dir)
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(target_dir)
        roots = sorted({p.split("/")[0] for p in zf.namelist() if p and not p.startswith("__MACOSX")})
    return {"installedRoots": roots, "targetDir": target_dir}

def set_addon_enabled(module_name, enabled):
    if enabled:
        addon_utils.enable(module_name, default_set=True, persistent=True)
    else:
        addon_utils.disable(module_name, default_set=True)
    return {"module": module_name, "enabled": enabled}

def list_addons():
    result = []
    for mod in addon_utils.modules():
        info = addon_utils.module_bl_info(mod)
        loaded_default, loaded_state = addon_utils.check(mod.__name__)
        ver = info.get("version", (0, 0, 0))
        result.append({
            "module": mod.__name__,
            "name": info.get("name", mod.__name__),
            "category": info.get("category", "General"),
            "version": ".".join(str(v) for v in ver),
            "enabled": bool(loaded_default or loaded_state),
        })
    return result

def _prop_to_node(data_path, data_obj, prop_name):
    prop = data_obj.bl_rna.properties.get(prop_name)
    if prop is None or prop.identifier in {"rna_type", "name"}:
        return None
    val = getattr(data_obj, prop_name, None)
    base_id = f"{data_path}.{prop_name}"
    label = prop.name or prop_name
    if prop.type == "BOOLEAN":
        return {"id": base_id, "kind": "toggle", "label": label, "path": data_path, "prop": prop_name, "value": bool(val)}
    if prop.type in {"FLOAT", "INT"}:
        step = 1 if prop.type == "INT" else max(0.001, float(getattr(prop, "step", 1.0)) * 0.01)
        return {
            "id": base_id,
            "kind": "slider",
            "label": label,
            "path": data_path,
            "prop": prop_name,
            "value": float(val) if val is not None else 0.0,
            "min": float(getattr(prop, "soft_min", 0.0)),
            "max": float(getattr(prop, "soft_max", 1.0)),
            "step": step,
        }
    if prop.type == "ENUM":
        opts = [{"label": item.name, "value": item.identifier} for item in prop.enum_items]
        kind = "segmented" if len(opts) <= 4 else "select"
        return {"id": base_id, "kind": kind, "label": label, "path": data_path, "prop": prop_name, "value": str(val), "options": opts}
    if prop.type == "STRING":
        return {"id": base_id, "kind": "text", "label": label, "path": data_path, "prop": prop_name, "value": str(val or "")}
    return None

def _resolve_path(data_path):
    parts = data_path.split(".")
    cur = bpy.context
    for p in parts:
        cur = getattr(cur, p)
    return cur

def set_property(data_path, prop_name, value):
    target = _resolve_path(data_path)
    setattr(target, prop_name, value)
    bpy.context.view_layer.update()
    return {"ok": True}

def invoke_operator(operator_id, kwargs=None, active_name=None):
    parts = operator_id.split(".", 1)
    op_cat = getattr(bpy.ops, parts[0])
    op_fn = getattr(op_cat, parts[1])
    active_obj = bpy.data.objects.get(active_name) if active_name else bpy.context.active_object
    override = get_view3d_override(active_obj, [active_obj] if active_obj else None)
    with bpy.context.temp_override(**override):
        res = op_fn(**(kwargs or {}))
    bpy.context.view_layer.update()
    return {"result": list(res)}

def sync_collider_mesh(name, flat_positions, flat_indices):
    verts = np.asarray(flat_positions, dtype=np.float32).reshape(-1, 3)
    tris = np.asarray(flat_indices, dtype=np.uint32).reshape(-1, 3)
    obj = bpy.data.objects.get(name)
    mesh = obj.data if (obj and obj.type == "MESH") else bpy.data.meshes.new(name)
    mesh.clear_geometry()
    mesh.from_pydata(verts.tolist(), [], tris.tolist())
    mesh.update()
    if obj is None:
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj["cs_role"] = "eva_collider"
        obj.modifiers.new(name="Collision", type="COLLISION")
    bpy.context.view_layer.update()
    return {"name": obj.name, "vertices": len(mesh.vertices), "triangles": len(tris)}

def extract_evaluated_meshes():
    depsgraph = bpy.context.evaluated_depsgraph_get()
    meshes = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.get("cs_role") == "eva_collider":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        if mesh is None:
            continue
        mesh.calc_loop_triangles()
        n_verts = len(mesh.vertices)
        n_tris = len(mesh.loop_triangles)
        pos = np.empty(n_verts * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", pos)
        idx = np.empty(n_tris * 3, dtype=np.uint32)
        mesh.loop_triangles.foreach_get("vertices", idx)
        topo_hash = hashlib.md5(idx.tobytes()).hexdigest()
        mat = np.array(obj.matrix_world, dtype=np.float32).T.reshape(-1)
        eval_obj.to_mesh_clear()
        meshes.append({
            "objectId": str(obj.get("cs_id", obj.name)),
            "name": obj.name,
            "topologyHash": topo_hash,
            "positions": pos,
            "indices": idx,
            "worldMatrix": mat,
            "visible": not obj.hide_viewport,
        })
    return meshes
`;
