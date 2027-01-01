import getpass
from typing import Optional

from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from pymongo.mongo_client import MongoClient

from photos_drive.shared.core.storage.cloudinary.client import (
    DEFAULT_RESERVED_CREDITS,
    CloudinaryClient,
)

'''
Scopes for read+write access.
Refer to https://developers.google.com/photos/overview/authorization#library-api-scopes
'''
READ_WRITE_SCOPES = [
    "https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata",
    "https://www.googleapis.com/auth/photoslibrary.appendonly",
    "https://www.googleapis.com/auth/drive.photos.readonly",
]


def prompt_user_for_mongodb_connection_string(prompt_text: str) -> str:
    """
    Prompts the user multiple times for the MongoDB connection string.
    It will test the connection out, and will ask again if it fails.

    Returns:
        str: The connection string
    """

    mongodb_connection_string = None
    while True:
        mongodb_connection_string = prompt_user_for_non_empty_password(prompt_text)
        try:
            mongodb_client: MongoClient = MongoClient(
                mongodb_connection_string,
            )
            mongodb_client.admin.command("ping")
            return mongodb_connection_string
        except Exception as e:
            print(f'Error: ${e}')
            print("Failed to connect to Mongo DB with connection string. Try again.")


def prompt_user_for_gphotos_credentials(
    scopes: list[str] = READ_WRITE_SCOPES,
    existing_client_id: Optional[str] = None,
    existing_client_secret: Optional[str] = None,
) -> Credentials:
    """
    Prompts the user to enter Google Photos account.

    Args:
        scopes (list[str]): A list of scopes, defaulted to READ_WRITE_SCOPES.

    Returns:
        Credentials: A set of credentials obtained.
    """
    credentials: Optional[Credentials] = None
    is_login_successful = False
    while not is_login_successful:
        client_id = (
            existing_client_id
            if existing_client_id
            else prompt_user_for_non_empty_password("Enter Google Photos Client ID: ")
        )
        client_secret = (
            existing_client_secret
            if existing_client_secret
            else prompt_user_for_non_empty_password(
                "Enter Google Photos client secret: "
            )
        )

        try:
            iaflow: InstalledAppFlow = InstalledAppFlow.from_client_config(
                client_config={
                    "web": {
                        "client_id": client_id,
                        "client_secret": client_secret,
                        "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                        "token_uri": "https://oauth2.googleapis.com/token",
                    }
                },
                scopes=scopes,
            )
            message = "Please visit this URL to authenticate: {url}"
            iaflow.run_local_server(
                authorization_prompt_message=message,
                success_message="The auth flow is complete; you may close this window.",
                open_browser=False,
                authorization_url_params={
                    "access_type": "offline",
                    "prompt": "consent",
                },
            )

            credentials = iaflow.credentials
            if not credentials:
                raise ValueError("Credentials is None!")

            if not credentials.scopes:
                raise ValueError("Missing scopes! Please try again.")

            chosen_scopes: set[str] = set(credentials.scopes)
            required_scopes: set[str] = set(scopes)
            if not required_scopes.issubset(chosen_scopes):
                raise ValueError(
                    f"Missing scopes! Got {chosen_scopes}, needed {required_scopes}"
                )

            is_login_successful = True
        except Exception as e:
            print(f'Error: ${e}')
            print("Failure in authenticating to Google Photos account. Try again.")
            credentials = None
            is_login_successful = False

    if not credentials:
        raise ValueError("Credentials is empty!")

    return credentials


def prompt_user_for_cloudinary_credentials(
    existing_cloud_name: Optional[str] = None,
    existing_api_key: Optional[str] = None,
) -> tuple[str, str, str, float]:
    """
    Prompts the user for Cloudinary credentials (cloud name, API key, API secret,
    and optional reserved monthly credits) and verifies connectivity via `/usage`.

    Returns:
        tuple[str, str, str, float]: (cloud_name, api_key, api_secret, reserved_credits)
    """
    while True:
        cloud_name = (
            existing_cloud_name
            if existing_cloud_name
            else prompt_user_for_non_empty_input_string("Enter Cloudinary Cloud Name: ")
        )
        api_key = (
            existing_api_key
            if existing_api_key
            else prompt_user_for_non_empty_password("Enter Cloudinary API Key: ")
        )
        api_secret = prompt_user_for_non_empty_password("Enter Cloudinary API Secret: ")
        reserved_credits = prompt_user_for_reserved_credits()

        try:
            client = CloudinaryClient(
                name=cloud_name,
                cloud_name=cloud_name,
                api_key=api_key,
                api_secret=api_secret,
                reserved_credits=reserved_credits,
            )
            client.get_usage()
            return cloud_name, api_key, api_secret, reserved_credits
        except Exception as e:
            print(f'Error: {e}')
            print(
                "Failed to connect to Cloudinary with provided credentials. Try again."
            )


def prompt_user_for_reserved_credits(
    default: float = DEFAULT_RESERVED_CREDITS,
) -> float:
    """
    Prompts the user for monthly Cloudinary credits to reserve for viewing
    bandwidth and transformations (defaults to 5.0).
    """
    while True:
        raw_input = input(
            f"Enter monthly credits to reserve for bandwidth/transforms "
            f"(default {default}): "
        ).strip()
        if not raw_input:
            return default
        try:
            value = float(raw_input)
            if value < 0:
                print("Reserved credits must be >= 0. Please try again.")
                continue
            return value
        except ValueError:
            print("Invalid number. Please enter a non-negative number.")


def prompt_user_for_non_empty_password(prompt_text: str) -> str:
    """Prompts the user for a password and ensures it's not empty."""
    while True:
        value = getpass.getpass(prompt_text)
        value = value.strip()

        if not value:
            print("Input cannot be empty. Please try again.")
        else:
            return value


def prompt_user_for_non_empty_input_string(prompt_text: str) -> str:
    """Prompts the user for a string and ensures it's not empty."""

    while True:
        name = input(prompt_text)
        stripped_name = name.strip()

        if not stripped_name:
            print("Input cannot be empty. Please try again.")

        else:
            return stripped_name


def prompt_user_for_yes_no_answer(prompt_text: str) -> bool:
    while True:
        raw_input = input(prompt_text)
        user_input = raw_input.strip().lower()

        if user_input in ["yes", "y"]:
            return True
        elif user_input in ["no", "n"]:
            return False
        else:
            print("Invalid input. Please enter \'y\' or \'n\'")


def prompt_user_for_options(prompt_text: str, options: list[str]) -> str:
    print(f'{prompt_text}: ')

    for i in range(1, len(options) + 1):
        print(f' {i} - {options[i - 1]}')

    while True:
        raw_input = input('Enter option: ')
        user_input = raw_input.strip()

        if user_input in options:
            return user_input
        else:
            print(f"Invalid input. Please enter one of the options in {options}")
