import java.io.Console;
import java.io.InputStream;
import java.nio.file.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HexFormat;

/** Owner-operated JDK 21 tool. Its only public output is the certificate fingerprint. */
public class OwnerKey {
    private static final String ALIAS = "okta-desk-mobile";

    private static Path location(String argument) throws Exception {
        Path requested = Path.of(argument).toAbsolutePath().normalize();
        Path directory = requested.getParent().toRealPath();
        for (Path parent = directory; parent != null; parent = parent.getParent()) {
            if (Files.isRegularFile(parent.resolve(".git")) || Files.isRegularFile(parent.resolve(".git/HEAD")) ||
                    (Files.isRegularFile(parent.resolve("HEAD")) && Files.isDirectory(parent.resolve("objects")))) {
                throw new IllegalArgumentException("Choose a private location outside Git");
            }
        }
        Path file = directory.resolve(requested.getFileName());
        if (Files.isSymbolicLink(file)) throw new IllegalArgumentException("Choose a regular keystore file");
        return file;
    }

    private static byte[] prove(Path file, char[] password, byte[] challenge) throws Exception {
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (InputStream input = Files.newInputStream(file)) { store.load(input, password); }
        if (store.size() != 1 || !store.isKeyEntry(ALIAS)) {
            throw new KeyStoreException("Expected one private entry for Okta-Desk Mobile");
        }
        X509Certificate certificate = (X509Certificate)store.getCertificate(ALIAS);
        certificate.checkValidity();
        Signature proof = Signature.getInstance("SHA256withRSA");
        proof.initSign((PrivateKey)store.getKey(ALIAS, password));
        proof.update(challenge);
        byte[] signature = proof.sign();
        proof.initVerify(certificate);
        proof.update(challenge);
        if (!proof.verify(signature)) throw new SignatureException("Recovery signing challenge failed");
        return MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
    }

    private static void create(Path primary, char[] password) throws Exception {
        boolean windows = System.getProperty("os.name").startsWith("Windows");
        Path keytool = Path.of(System.getProperty("java.home"), "bin", windows ? "keytool.exe" : "keytool");
        Path directory = Files.createTempDirectory(primary.getParent(), ".desk-mobile-");
        Path staged = directory.resolve("new.p12");
        try {
            ProcessBuilder builder = new ProcessBuilder(keytool.toString(), "-genkeypair", "-noprompt",
                    "-storetype", "PKCS12", "-alias", ALIAS, "-keyalg", "RSA", "-keysize", "3072",
                    "-sigalg", "SHA256withRSA", "-validity", "10000", "-dname", "CN=Okta-Desk Mobile",
                    "-keystore", staged.toString(), "-storepass:env", "OKTA_MOBILE_SETUP_PASSWORD");
            builder.environment().put("OKTA_MOBILE_SETUP_PASSWORD", new String(password));
            Process process = builder.inheritIO().start();
            builder.environment().remove("OKTA_MOBILE_SETUP_PASSWORD");
            if (process.waitFor() != 0) throw new KeyStoreException("Key generation failed");
            if (!windows) Files.setPosixFilePermissions(staged, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
            Files.move(staged, primary);
        } finally {
            Files.deleteIfExists(staged);
            Files.deleteIfExists(directory);
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 3 || !java.util.Set.of("init", "backup", "verify").contains(args[0])) {
            throw new IllegalArgumentException("Usage: java OwnerKey.java init|backup|verify PRIMARY.p12 BACKUP.p12");
        }
        String operation = args[0];
        Path primary = location(args[1]), backup = location(args[2]);
        if (Files.isSameFile(primary.getParent(), backup.getParent())) {
            throw new IllegalArgumentException("Select separate private locations for the primary and recovery copies");
        }
        if (operation.equals("init") && (Files.exists(primary) || Files.exists(backup))) {
            throw new FileAlreadyExistsException("A copy exists. Use verify or backup; do not generate a replacement.");
        }
        if (Files.exists(primary) && Files.exists(backup) && Files.isSameFile(primary, backup)) {
            throw new IllegalArgumentException("The backup must be an independent file");
        }
        Console console = System.console();
        if (console == null) throw new IllegalStateException("Start from an interactive terminal on the owner's trusted computer");
        char[] password = console.readPassword("Keystore passphrase: ");
        if (password == null) throw new IllegalArgumentException("A passphrase is required");
        try {
            if (operation.equals("init")) {
                char[] again = console.readPassword("Repeat the new passphrase: ");
                boolean valid = password.length >= 16 && Arrays.equals(password, again);
                if (again != null) Arrays.fill(again, '\0');
                if (!valid) throw new IllegalArgumentException("Use a matching passphrase of at least 16 characters");
                create(primary, password);
            }
            byte[] challenge = new byte[32];
            new SecureRandom().nextBytes(challenge);
            byte[] expected = prove(primary, password, challenge);
            if (!operation.equals("verify") && !Files.exists(backup)) {
                Path copyDir = Files.createTempDirectory(backup.getParent(), ".desk-recovery-");
                Path copy = copyDir.resolve("checked.p12");
                try {
                    Files.copy(primary, copy);
                    if (Files.getFileStore(copy).supportsFileAttributeView("posix")) {
                        Files.setPosixFilePermissions(copy, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
                    }
                    if (!MessageDigest.isEqual(expected, prove(copy, password, challenge))) {
                        throw new KeyStoreException("Incomplete recovery copy");
                    }
                    Files.move(copy, backup);
                } finally {
                    Files.deleteIfExists(copy);
                    Files.deleteIfExists(copyDir);
                }
            }
            if (!MessageDigest.isEqual(expected, prove(backup, password, challenge))) {
                throw new KeyStoreException("Different certificates in the primary and recovery copies");
            }
            System.out.println("OKTA_MOBILE_SIGNER_READY " + HexFormat.of().formatHex(expected));
        } finally {
            Arrays.fill(password, '\0');
        }
    }
}
