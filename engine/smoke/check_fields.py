"""Check the compact field export against an actual openEMS HDF5 volume."""
import sys
import tempfile
from pathlib import Path

import h5py
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from run_sim import convert_dump, cplx


def check(path):
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / "field.bin"
        dump = {"domain": "freq", "quantity": path.stem, "name": path.stem}
        info = convert_dump(path, dump, binary, 1e-3)
        shape = [len(info[k]) for k in "zyx"]
        fields = np.fromfile(binary, dtype="<i2").reshape(-1, 3, 2, *shape) * info["scale"]
        with h5py.File(path, "r") as f:
            fd = f["FieldData/FD"]
            for i, frame in enumerate(fields):
                raw = fd["f%d" % i][()].transpose(0, 3, 2, 1)
                np.testing.assert_allclose(frame[:, 0], raw.real, atol=info["scale"], rtol=0)
                np.testing.assert_allclose(frame[:, 1], raw.imag, atol=info["scale"], rtol=0)
        print(path, "verified", fields.shape)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Pass one or more openEMS frequency-domain HDF5 paths")
    for arg in sys.argv[1:]:
        check(Path(arg))
    for value in (np.nan, np.inf):
        np.testing.assert_raises(ValueError, cplx, [value])
