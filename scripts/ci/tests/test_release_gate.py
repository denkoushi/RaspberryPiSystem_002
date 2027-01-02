"""Include release gate tests in repo-policy discovery."""
import importlib.util
from pathlib import Path

tests = Path(__file__).resolve().parents[2] / 'release-gate/tests'


def load(name):
    spec = importlib.util.spec_from_file_location('ci_' + name, tests / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ReleaseGateEntryTest = load('test_release_gate_entry').ReleaseGateEntryTest
ReadPi5StatusTest = load('test_read_pi5_status').ReadPi5StatusTest
ReadImageShaTest = load('test_read_image_sha').ReadImageShaTest
MergeHoldTest = load('test_merge_hold').MergeHoldTest
MergePrTest = load('test_merge_pr').MergePrTest
UpdateAllClientsHoldTest = load('test_update_all_clients_hold').UpdateAllClientsHoldTest
VerifyGateTest = load('test_release_pc').VerifyGateTest
ReleaseCallTest = load('test_release_pc').ReleaseCallTest
ReleaseClientTest = load('test_release_pc').ReleaseClientTest
StartReleaseTest = load('test_start_release').StartReleaseTest
AskDeepseekEntryTest = load('test_ask_deepseek').AskDeepseekEntryTest
AskDeepseekClientTest = load('test_ask_deepseek').AskDeepseekClientTest
