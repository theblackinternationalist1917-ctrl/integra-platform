"""Prepared arrays must not keep upstream files locked on Windows."""
import json
import struct


def test_safetensors_can_be_removed_with_live_arrays(tmp_path):
    import numpy as np
    from integra_runtime.nli import read_safetensors
    header = json.dumps({'weight': {'dtype': 'F32', 'shape': [2, 2], 'data_offsets': [0, 16]}}).encode()
    source = tmp_path / 'upstream.safetensors'
    source.write_bytes(struct.pack('<Q', len(header)) + header + np.array([[1, 2], [3, 4]], dtype=np.float32).tobytes())
    arrays = read_safetensors(source)
    source.unlink()
    np.testing.assert_array_equal(arrays['weight'], [[1, 2], [3, 4]])
