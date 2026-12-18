"""Exercise private image arguments and cache keys without using a registry."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('builder', Path(__file__).with_name('build-r-images.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class BuildProfileTest(unittest.TestCase):
    def simulate(self, context, enabled):
        output = context / 'record.json'
        args = ['build-r-images.py', '--registry', 'example.invalid', '--profile', 'private',
                '--output', str(output)]
        if enabled:
            args.append('--trusted-methods')
        with patch.object(builder, 'CONTEXT', context), patch.object(sys, 'argv', args), \
                patch.object(builder, 'run') as run, patch.object(builder, 'digest') as digest, \
                contextlib.redirect_stdout(io.StringIO()):
            digest.side_effect = [None, 'sha256:' + '1'*64, 'sha256:' + '2'*64]
            builder.main()
            self.assertIn('INSTALL_TRUSTED_METHOD_PACKAGES=' + str(enabled).lower(),
                          run.call_args_list[0].args[0])
            self.assertEqual(json.loads(output.read_text())['trustedMethods'], enabled)
            return digest.call_args_list[0].args[0]

    def test_profile_and_installer_invalidate_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            context = Path(directory)
            for name in ('Dockerfile', 'image-packages.R', 'install-r-packages.sh', 'install-velocity.R'):
                shutil.copyfile(builder.CONTEXT / name, context / name)
            default = self.simulate(context, False)
            trusted = self.simulate(context, True)
            self.assertNotEqual(default, trusted)
            (context / 'install-velocity.R').write_text('# updated')
            self.assertNotEqual(trusted, self.simulate(context, True))
            rules = (builder.CONTEXT / '.dockerignore').read_text().splitlines()
            self.assertIn('!install-velocity.R', rules)


if __name__ == '__main__':
    unittest.main()
