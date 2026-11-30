# Workflow templates

Server-side ComfyUI graphs in API format. Clients never send graphs. They send a task, a
registry model ID, and parameters. The worker validates the parameters against the model's
capability schema (`models/registry.yaml`), then fills them into a template.

## Format

```json
{
  "id": "z_image_t2i",
  "version": 1,
  "graph": { "<node id>": { "class_type": "...", "inputs": { ... } } },
  "bindings": { "<param>": [["<node id>", "<input name>"], ...] },
  "progress": { "sampler_nodes": ["3"] },
  "output": { "node": "9", "kind": "image" }
}
```

- `bindings` map a validated parameter onto one or more node inputs. Values are set as typed
  JSON values on a deep copy of the graph, never by string substitution, so a prompt cannot
  change the graph.
- `steps_split` is derived by the worker (`steps // 2`) for the two-expert Wan 2.2 14B graph.
- `progress.sampler_nodes` are the nodes whose step events count toward progress, in run order.
- Bump `version` whenever a graph changes. The template ID and version are stored with every
  generated file so a result can be reproduced.

Each template was derived from the official template shipped with ComfyUI
(`comfyui-workflow-templates`), and checked against the running ComfyUI's `/object_info`.
