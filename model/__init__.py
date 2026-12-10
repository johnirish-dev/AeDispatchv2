"""AeDispatch v2 risk model: data loading, features, training and evaluation.

The modules are added stage by stage (registry and calendar, case data, weather,
spatial features, model, evaluation, cut-offs).
"""

import os

# One thread for the numeric libraries: with one per core they reserve about 190 MB of extra memory,
# and these data are too small to gain from it. Set before numpy is first imported; a value already
# set in the environment wins. Fitted probabilities can differ from a multi-threaded fit by about 1e-9.
for _name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_name, "1")

__version__ = "0.1.0"
