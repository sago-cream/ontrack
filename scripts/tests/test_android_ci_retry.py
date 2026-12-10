import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('ci_retry', Path(__file__).resolve().parents[1] / 'android-ci-retry.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class EmulatorRetryTests(unittest.TestCase):
    def classify(self, failure='', system_error="device 'emulator-5554' not found", malformed=False):
        with tempfile.TemporaryDirectory() as directory:
            text = '<broken' if malformed else f'<testsuite><testcase><failure>{failure}</failure></testcase><system-err>{system_error}</system-err></testsuite>'
            Path(directory, 'TEST-device.xml').write_text(text)
            return module.disconnected_without_assertions(directory)

    def test_disconnect_with_empty_failure_gets_one_retry(self):
        self.assertTrue(self.classify())

    def test_app_assertion_cannot_be_hidden_by_a_later_disconnect(self):
        self.assertFalse(self.classify('java.lang.AssertionError: expected selected train'))

    def test_normal_failure_or_invalid_report_cannot_be_retried(self):
        self.assertFalse(self.classify(system_error='instrumentation assertion failed'))
        self.assertFalse(self.classify(malformed=True))


if __name__ == '__main__':
    unittest.main()
