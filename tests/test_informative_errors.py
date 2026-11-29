import unittest
from app.services.runner import PipelineRunner

class TestInformativeErrors(unittest.TestCase):
    def test_503_error_formatting(self):
        err = "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable."
        formatted = PipelineRunner.format_informative_error(err)
        self.assertIn("503 UNAVAILABLE", formatted)
        self.assertIn("Сетевой сбой провайдера ИИ", formatted)
        self.assertIn("экспоненциальным backoff", formatted)

    def test_429_error_formatting(self):
        err = "ResourceExhausted: rate limit exceeded 429"
        formatted = PipelineRunner.format_informative_error(err)
        self.assertIn("429 RATE LIMIT", formatted)
        self.assertIn("кулдаун", formatted)

    def test_generic_test_failure_formatting(self):
        err = "AssertionError: 1 != 2 in test_calc.py"
        formatted = PipelineRunner.format_informative_error(err, code=1, test_cmd="pytest")
        self.assertIn("Код возврата 1", formatted)
        self.assertIn("`pytest`", formatted)

if __name__ == "__main__":
    unittest.main()
